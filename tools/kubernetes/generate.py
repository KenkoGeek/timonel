"""Offline, digest-verified generation of the first closed Kubernetes profiles."""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess
from workload_profiles import (NEW_KINDS, NEW_GROUPS, NEW_CLUSTER_KINDS, NEW_FIELDS,
                               PROJECTIONS, QUANTITY, INT_OR_STRING, refine)

ROOT = pathlib.Path(__file__).resolve().parents[2]
LOCK = ROOT / "tools/kubernetes/source-lock.json"
OUT = ROOT / "src/integrations/kubernetes/generated"
CORE = "api__v1_openapi.json"
META = "io.k8s.apimachinery.pkg.apis.meta.v1.ObjectMeta"
KINDS = ("ConfigMap", "Secret", "ServiceAccount", "Namespace", "Role", "ClusterRole", "PriorityClass", "VolumeAttributesClass",
         "RoleBinding", "ClusterRoleBinding", "StorageClass", "IngressClass", "RuntimeClass") + NEW_KINDS
GROUPS = {"Role": "rbac.authorization.k8s.io", "ClusterRole": "rbac.authorization.k8s.io",
          "PriorityClass": "scheduling.k8s.io", "VolumeAttributesClass": "storage.k8s.io",
          "RoleBinding": "rbac.authorization.k8s.io", "ClusterRoleBinding": "rbac.authorization.k8s.io",
          "StorageClass": "storage.k8s.io", "IngressClass": "networking.k8s.io", "RuntimeClass": "node.k8s.io"} | NEW_GROUPS
CLUSTER_KINDS = {"Namespace", "ClusterRole", "PriorityClass", "VolumeAttributesClass",
                 "ClusterRoleBinding", "StorageClass", "IngressClass", "RuntimeClass"} | NEW_CLUSTER_KINDS


def source_file(kind):
    group = GROUPS.get(kind)
    return CORE if group is None else f"apis__{group}__{api_version(kind).rsplit('/', 1)[-1]}_openapi.json"


def api_version(kind):
    if kind == "HorizontalPodAutoscaler":
        return "autoscaling/v2"
    return GROUPS[kind] + "/v1" if kind in GROUPS else "v1"
METADATA = {"name", "namespace", "labels", "annotations"}
FIELDS = {
    "ConfigMap": {"data", "binaryData", "immutable"},
    "Secret": {"data", "stringData", "immutable", "type"},
    "ServiceAccount": {"automountServiceAccountToken", "imagePullSecrets"},
    "Namespace": set(),
    "Role": {"rules"},
    "ClusterRole": {"rules"},
    "PriorityClass": {"description", "globalDefault", "preemptionPolicy", "value"},
    "VolumeAttributesClass": {"driverName", "parameters"},
    "RoleBinding": {"roleRef", "subjects"},
    "ClusterRoleBinding": {"roleRef", "subjects"},
    "StorageClass": {"allowVolumeExpansion", "allowedTopologies", "mountOptions", "parameters",
                     "provisioner", "reclaimPolicy", "volumeBindingMode"},
    "IngressClass": {"spec"},
    "RuntimeClass": {"handler", "scheduling"},
} | NEW_FIELDS
ANNOTATIONS = {"description", "default", "x-kubernetes-list-type",
               "x-kubernetes-list-map-keys", "x-kubernetes-patch-strategy",
               "x-kubernetes-patch-merge-key", "x-kubernetes-map-type", "x-kubernetes-group-version-kind"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def json_load(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "duplicate JSON member")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique)


def json_text(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"))


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def load_documents(directory, entry):
    documents = {}
    for source in entry["documents"]:
        name = source["file"]
        require(re.fullmatch(r"(api__v1|apis__[a-z0-9.-]+__v[0-9]+(?:(?:alpha|beta)[0-9]+)?)_openapi.json", name), "unsafe source path")
        raw = (directory / entry["version"] / name).read_bytes()
        require(digest(raw) == source["sha256"], f"digest mismatch: {name}")
        data = json_load(raw)
        require(data["openapi"] == "3.0.0", "unexpected OpenAPI dialect")
        require(name not in documents, "duplicate document")
        documents[name] = data
    return documents


def gvk(value):
    group, version, kind = (value.get(k) for k in ("group", "version", "kind"))
    require(all(isinstance(v, str) for v in (group, version, kind)), "invalid GVK")
    return ((group + "/") if group else "") + version + "/" + kind


def inventory(documents):
    definitions, collections, subresources = set(), {}, []
    for filename, doc in documents.items():
        schemas = doc["components"]["schemas"]
        for schema in schemas.values():
            for identity in schema.get("x-kubernetes-group-version-kind", []):
                definitions.add(gvk(identity))
        for path, operations in doc["paths"].items():
            post = operations.get("post")
            if not post or not post.get("x-kubernetes-group-version-kind"):
                continue
            identity = gvk(post["x-kubernetes-group-version-kind"])
            match = re.fullmatch(r"(/api/v1|/apis/[a-z0-9.-]+/v[0-9]+(?:(?:alpha|beta)[0-9]+)?)(/namespaces/\{namespace\})?/([a-z0-9]+)", path)
            if not match:
                subresources.append({"gvk": identity, "path": path})
                continue
            prefix, namespaced, plural = match.groups()
            expected = ("v1" if prefix == "/api/v1" else prefix.removeprefix("/apis/"))
            require(identity.rsplit("/", 1)[0] == expected, f"unexpected collection identity {path}")
            # A collection POST does not prove persistent declarative semantics.
            # GET list and a named resource path are additional static signals.
            named = doc["paths"].get(path + "/{name}", {})
            resource = {
                "gvk": identity, "resource": plural,
                "scope": "Namespaced" if namespaced else "Cluster",
                "path": path, "source": filename,
                "collectionVerbs": sorted(k for k in operations if k in {"get", "post", "delete", "put", "patch"}),
                "namedVerbs": sorted(k for k in named if k in {"get", "post", "delete", "put", "patch"}),
                "classification": "declarative-candidate" if "get" in operations and "get" in named else "operation-envelope",
                "featureGate": "unverified",
            }
            require(identity not in collections, f"ambiguous collection {identity}")
            collections[identity] = resource
    return {"definitionGvks": sorted(definitions),
            "collections": [collections[k] for k in sorted(collections)],
            "subresourcePosts": sorted(subresources, key=lambda x: (x["gvk"], x["path"]))}


def normalize(schema, schemas, selected=None, required=(), stack=(), projections=None, decisions=None):
    """Only the supported structural subset; no unknown-keyword downgrade."""
    require(isinstance(schema, dict), "unsupported schema")
    projections = {} if projections is None else projections
    decisions = {} if decisions is None else decisions
    keys = set(schema) - ANNOTATIONS
    if "$ref" in schema or "allOf" in schema:
        if "$ref" in schema:
            require(keys == {"$ref"}, "reference siblings unsupported")
            ref = schema["$ref"]
        else:
            require(keys == {"allOf"} and len(schema["allOf"]) == 1 and set(schema["allOf"][0]) == {"$ref"}, "unsupported allOf")
            ref = schema["allOf"][0]["$ref"]
        require(ref.startswith("#/components/schemas/"), "external reference")
        name = ref.removeprefix("#/components/schemas/")
        require(name not in stack and name in schemas and len(stack) < 32, "recursive/missing reference")
        if name == QUANTITY:
            target = schemas[name]
            require({k: v for k, v in target.items() if k != "description"} == {"oneOf": [{"type": "string"}, {"type": "number"}]}, "unsupported Quantity source")
            decisions[name] = {"representation": "nonnegative bounded quantity strings", "excluded": ["numeric form"]}
            return {"type": "string"}
        if name == INT_OR_STRING:
            target = schemas[name]
            require({k: v for k, v in target.items() if k != "description"} == {"format": "int-or-string", "oneOf": [{"type": "integer"}, {"type": "string"}]}, "unsupported IntOrString source")
            decisions[name] = {"representation": "bounded integer or string"}
            return {"oneOf": [{"type": "integer", "minimum": -2147483648, "maximum": 2147483647}, {"type": "string"}]}
        if selected is None and name in projections:
            selected = projections[name]
            decisions[name] = {"included": sorted(selected), "excluded": sorted(set(schemas[name]["properties"]) - selected)}
        return normalize(schemas[name], schemas, selected, required, stack + (name,), projections, decisions)
    kind = schema.get("type")
    allowed = {"type", "nullable", "enum", "minLength", "maxLength", "minimum", "maximum",
               "minItems", "maxItems", "uniqueItems", "properties", "required", "additionalProperties", "items", "format"}
    require(keys <= allowed, f"unsupported schema keywords {keys-allowed}")
    require(kind in {"object", "array", "string", "boolean", "integer", "number"}, "unsupported type")
    require(schema.get("nullable", False) is False, "nullable not supported in first profile")
    result = {"type": kind}
    if "format" in schema:
        if schema["format"] == "int32" and kind == "integer":
            result.update({"minimum": -2147483648, "maximum": 2147483647})
        elif schema["format"] == "int64" and kind == "integer":
            # The public API is JavaScript; fail closed beyond safe integers.
            result.update({"minimum": -9007199254740991, "maximum": 9007199254740991})
        else:
            require(schema["format"] == "byte" and kind == "string", "unsupported format")
        # Runtime checks canonical base64 separately, using bounded data.
    for key in ("enum", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "uniqueItems"):
        if key in schema:
            if key == "minimum" and key in result:
                result[key] = max(result[key], schema[key])
            elif key == "maximum" and key in result:
                result[key] = min(result[key], schema[key])
            else:
                result[key] = schema[key]
    if kind == "object":
        props = schema.get("properties", {})
        if selected is not None:
            require(selected <= props.keys(), "selected field absent upstream")
            props = {k: v for k, v in props.items() if k in selected}
        required_fields = set(schema.get("required", [])) | set(required)
        require(required_fields <= props.keys(), "required field excluded")
        result["properties"] = {k: normalize(v, schemas, stack=stack, projections=projections, decisions=decisions) for k, v in sorted(props.items())}
        if required_fields:
            result["required"] = sorted(required_fields)
        additional = schema.get("additionalProperties", False)
        require(additional is not True, "open untyped mapping")
        result["additionalProperties"] = normalize(additional, schemas, stack=stack, projections=projections, decisions=decisions) if additional is not False else False
    elif kind == "array":
        result["items"] = normalize(schema["items"], schemas, stack=stack, projections=projections, decisions=decisions)
    return result


def require_fields(schema, *fields):
    require(set(fields) <= schema["properties"].keys(), "refinement field absent upstream")
    schema["required"] = sorted(set(schema.get("required", [])) | set(fields))


def enum_field(schema, field, values):
    member = schema["properties"][field]
    require(member["type"] == "string", "enum refinement requires a string")
    if "enum" in member:
        require(set(values) <= set(member["enum"]), "enum refinement contradicts upstream")
    member["enum"] = values


def refine_profile(kind, props):
    """Explicit conservative authoring policy, separate from upstream structure."""
    if kind in {"RoleBinding", "ClusterRoleBinding"}:
        ref = props["roleRef"]
        require_fields(ref, "apiGroup")  # cdk8s and RBAC require explicit group.
        enum_field(ref, "apiGroup", ["rbac.authorization.k8s.io"])
        enum_field(ref, "kind", ["ClusterRole", "Role"] if kind == "RoleBinding" else ["ClusterRole"])
        enum_field(props["subjects"]["items"], "kind", ["ServiceAccount", "User", "Group"])
    elif kind == "StorageClass":
        enum_field({"properties": props}, "reclaimPolicy", ["Delete", "Retain"])
        enum_field({"properties": props}, "volumeBindingMode", ["Immediate", "WaitForFirstConsumer"])
    elif kind == "IngressClass":
        spec = props["spec"]
        require_fields(spec, "controller")
        params = spec["properties"]["parameters"]
        require_fields(params, "scope")
        enum_field(params, "scope", ["Cluster", "Namespace"])


def profile(kind, document):
    schemas = document["components"]["schemas"]
    # Identify the versioned definition by its authoritative GVK, not a guessed class name.
    identity = api_version(kind) + "/" + kind
    matches = [key for key, value in schemas.items()
               if identity in [gvk(g) for g in value.get("x-kubernetes-group-version-kind", [])]]
    require(len(matches) == 1, f"ambiguous definition: {identity}")
    name = matches[0]
    source = schemas[name]
    require(identity in [gvk(g) for g in source["x-kubernetes-group-version-kind"]], "unexpected resource identity")
    require(source.get("type") == "object" and
            set(source) - ANNOTATIONS <= {"type", "properties", "required"}, "unsupported resource root")
    require(set(source.get("required", [])) <= FIELDS[kind] | {"apiVersion", "kind", "metadata"}, "required source field excluded")
    meta = METADATA - ({"namespace"} if kind in CLUSTER_KINDS else set())
    metadata = normalize(source["properties"]["metadata"], schemas, meta, ("name",))
    # Explicit authored name; no server-generated metadata or status.
    props = {"metadata": metadata}
    decisions = {}
    for field in sorted(FIELDS[kind]):
        selected = {"nodeSelector"} if kind == "RuntimeClass" and field == "scheduling" else None
        props[field] = normalize(source["properties"][field], schemas, selected, projections=PROJECTIONS.get(kind, {}), decisions=decisions)
    refine_profile(kind, props)
    refine(kind, props, require_fields, enum_field)
    required = sorted(set(source.get("required", [])) - {"apiVersion", "kind"} | {"metadata"} | ({"value"} if kind == "PriorityClass" else {"spec"} if kind == "IngressClass" else set()))
    if kind in NEW_KINDS:
        required = sorted(set(required) | {"spec"})
    author = {"type": "object", "properties": props, "required": required, "additionalProperties": False}
    manifest = {"type": "object", "properties": {**props,
                "apiVersion": {"type": "string", "const": api_version(kind)},
                "kind": {"type": "string", "const": kind}},
                "required": sorted(set(required) | {"apiVersion", "kind"}), "additionalProperties": False}
    return author, manifest, {
        "definition": name, "metadataDefinition": META,
        **({"nestedProjections": decisions, "profile": "restricted-authoring"} if kind in NEW_KINDS else {}),
        "bindingFieldMappings": {"/rules/items/nonResourceURLs": "nonResourceUrLs"} if kind in {"Role", "ClusterRole"} else
            {"/spec/clusterIP": "clusterIp", "/spec/ports/items/targetPort": "IntOrString"} if kind == "Service" else
            {"/spec/ingress/items/ports/items/port": "IntOrString", "/spec/egress/items/ports/items/port": "IntOrString"} if kind == "NetworkPolicy" else
            {"/spec/minAvailable": "IntOrString", "/spec/maxUnavailable": "IntOrString"} if kind == "PodDisruptionBudget" else
            {"/spec/resources/requests": "Quantity map", "/spec/resources/limits": "Quantity map"} if kind == "PersistentVolumeClaim" else
            {"container resources.requests": "Quantity map", "container resources.limits": "Quantity map"} if kind in {"Pod", "Deployment", "Job", "StatefulSet", "DaemonSet", "CronJob"} else {},
        "sourceSchemaSha256": digest(json_text(source).encode()),
        "sourceMetadataSha256": digest(json_text(schemas[META]).encode()),
        "authoredSchemaSha256": digest(json_text(author).encode()),
        "manifestSchemaSha256": digest(json_text(manifest).encode()),
        "excludedNestedFields": ["/scheduling/tolerations"] if kind == "RuntimeClass" else [],
        "includedRootFields": sorted(props),
        "excludedRootFields": sorted(set(source["properties"]) - set(props) - {"apiVersion", "kind"}),
        "includedMetadataFields": sorted(meta),
        "excludedMetadataFields": sorted(set(schemas[META]["properties"]) - meta),
    }


def ts_type(schema):
    if "oneOf" in schema:
        return " | ".join(ts_type(branch) for branch in schema["oneOf"])
    kind = schema["type"]
    if kind == "object":
        props = schema["properties"]
        if not props and schema["additionalProperties"] is not False:
            return "Readonly<Record<string, " + ts_type(schema["additionalProperties"]) + ">>"
        require(schema["additionalProperties"] is False, "mixed object unsupported")
        return "{ " + " ".join("readonly " + json.dumps(k) + ("" if k in schema.get("required", []) else "?") + ": " + ts_type(v) + ";" for k, v in props.items()) + " }"
    if kind == "array":
        # cdk8s constructor props use mutable array types. The runtime snapshots
        # input before construction; caller array mutations cannot change resources.
        return "Array<" + ts_type(schema["items"]) + ">"
    if "enum" in schema:
        return " | ".join(json.dumps(x) for x in schema["enum"])
    return "number" if kind in {"integer", "number"} else kind


def format_ts(text, path):
    return subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--stdin-filepath", str(path)],
                          cwd=ROOT, input=text, text=True, check=True, capture_output=True).stdout


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", type=pathlib.Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    lock = json_load(LOCK.read_bytes())
    outputs = {}
    evidence = []
    availability = {}
    bindings_source = (ROOT / "node_modules/cdk8s-plus-34/lib/imports/k8s.d.ts").read_bytes()
    # The class GVK literal is recorded in the T078 inventory; use the
    # actual generated JS static GVK declarations rather than inference
    # from class names.
    js = (ROOT / "node_modules/cdk8s-plus-34/lib/imports/k8s.js").read_text()
    bindings = {a + "/" + b for a, b in re.findall(r"apiVersion:\s*'([^']+)',\s*kind:\s*'([^']+)'", js)}
    require(len(bindings) == 175, "unexpected binding inventory")
    for entry in lock:
        version = entry["version"]
        documents = load_documents(args.sources, entry)
        info = inventory(documents)
        info["version"] = version
        info["sourceCommit"] = entry["sourceCommit"]
        info["bindingDeclarationSha256"] = digest(bindings_source)
        info["bindingGvkCount"] = len(bindings)
        info["bindingCollectionMatches"] = sum(r["gvk"] in bindings for r in info["collections"])
        info["profiles"] = {}
        imports, exports, schema_entries = [], [], []
        prefix = "v" + version.replace(".", "_")
        for kind in KINDS:
            filename = source_file(kind)
            author, manifest, report = profile(kind, documents[filename])
            resource = next(r for r in info["collections"] if r["gvk"] == api_version(kind) + "/" + kind)
            require(resource["classification"] == "declarative-candidate" and resource["gvk"] in bindings, "resource unavailable")
            require(resource["scope"] == ("Cluster" if kind in CLUSTER_KINDS else "Namespaced"), "source scope disagrees with profile")
            contract = {"author": author, "manifest": manifest, "evidence": {
                "version": version, "sourceCommit": entry["sourceCommit"],
                "sourceDigest": "sha256:" + next(d["sha256"] for d in entry["documents"] if d["file"] == filename),
                "schemaDigest": "sha256:" + report["manifestSchemaSha256"],
                "apiVersion": api_version(kind), "kind": kind, "scope": resource["scope"], "resource": resource["resource"]}}
            info["profiles"][kind] = report
            module = "// Generated by tools/kubernetes/generate.py. Do not edit.\n"
            module += "export type " + kind + "Props = " + ts_type(author) + ";\n"
            if kind in NEW_KINDS:
                module += "const author = " + json_text(author) + " as const;\n"
                manifest_fields = {k: v for k, v in manifest["properties"].items() if k in {"apiVersion", "kind"}}
                module += "export const schema = {author, evidence: " + json_text(contract["evidence"]) + ", manifest: {...author, properties: {...author.properties, " + json_text(manifest_fields)[1:-1] + "}, required: " + json_text(manifest["required"]) + "}} as const;\n"
            else:
                module += "export const schema = " + json_text(contract) + " as const;\n"
            stem = re.sub(r"(?<!^)(?=[A-Z])", "-", kind).lower()
            path = OUT / prefix / (stem + ".ts")
            outputs[path] = format_ts(module, path)
            imports.append("import { schema as " + kind + " } from './" + prefix + "/" + stem + ".js';")
            exports.append("export type { " + kind + "Props } from './" + prefix + "/" + stem + ".js';")
            schema_entries.append(kind)
        path = OUT / (prefix + ".ts")
        module = "// Generated by tools/kubernetes/generate.py. Do not edit.\n" + "\n".join(imports + exports)
        module += "\nexport const schemas = {" + ",".join(schema_entries) + "} as const;\n"
        outputs[path] = format_ts(module, path)
        availability[version] = [r["gvk"] for r in info["collections"] if r["classification"] == "declarative-candidate"]
        evidence.append(info)
    path = OUT / "availability.ts"
    outputs[path] = format_ts("// Generated by tools/kubernetes/generate.py. Do not edit.\nexport const available = " + json_text(availability) + " as const;\n", path)
    path = ROOT / "tools/kubernetes/coverage.json"
    outputs[path] = format_ts(json.dumps(evidence, indent=2, sort_keys=True) + "\n", path)
    for path, content in outputs.items():
        if args.check:
            require(path.read_text() == content, f"generated output differs: {path}")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)
    for item in evidence:
        print(item["version"], "definitions", len(item["definitionGvks"]), "collection POST", len(item["collections"]), "binding matches", item["bindingCollectionMatches"], "closed profiles", len(item["profiles"]))


if __name__ == "__main__":
    main()
