"""Explicit projections for the restricted workload/networking/policy profiles.

Every field is selected from an exact OpenAPI definition. Unsupported branches
are recorded by the normalizer; this is not a general OpenAPI implementation.
"""

NEW_KINDS = (
    "Pod", "Deployment", "Job", "Service", "NetworkPolicy",
    "HorizontalPodAutoscaler", "ValidatingAdmissionPolicy", "ValidatingAdmissionPolicyBinding",
    "StatefulSet", "DaemonSet", "CronJob", "Ingress", "PersistentVolumeClaim", "PodDisruptionBudget",
)
NEW_GROUPS = {
    "Deployment": "apps", "Job": "batch", "NetworkPolicy": "networking.k8s.io",
    "HorizontalPodAutoscaler": "autoscaling",
    "ValidatingAdmissionPolicy": "admissionregistration.k8s.io",
    "ValidatingAdmissionPolicyBinding": "admissionregistration.k8s.io",
    "StatefulSet": "apps", "DaemonSet": "apps", "CronJob": "batch",
    "Ingress": "networking.k8s.io", "PodDisruptionBudget": "policy",
}
NEW_CLUSTER_KINDS = {"ValidatingAdmissionPolicy", "ValidatingAdmissionPolicyBinding"}
NEW_FIELDS = {kind: {"spec"} for kind in NEW_KINDS}

CORE = "io.k8s.api.core.v1."
META = "io.k8s.apimachinery.pkg.apis.meta.v1."
NET = "io.k8s.api.networking.v1."
AUTO = "io.k8s.api.autoscaling.v2."
ADMISSION = "io.k8s.api.admissionregistration.v1."

POD_SPEC = {
    CORE + "PodSpec": {
        "containers", "restartPolicy", "automountServiceAccountToken",
        "serviceAccountName", "nodeSelector", "imagePullSecrets", "runtimeClassName",
    },
    CORE + "Container": {
        "name", "image", "imagePullPolicy", "command", "args", "ports", "env", "resources",
    },
    CORE + "ContainerPort": {"containerPort", "name", "protocol"},
    CORE + "EnvVar": {"name", "value"},
    CORE + "ResourceRequirements": {"limits", "requests"},
}
TEMPLATE = {
    **POD_SPEC,
    CORE + "PodTemplateSpec": {"metadata", "spec"},
    META + "ObjectMeta": {"labels", "annotations"},
}
SELECTOR = {META + "LabelSelector": {"matchLabels"}}
MATCH = {
    **SELECTOR,
    ADMISSION + "MatchResources": {"namespaceSelector", "objectSelector", "resourceRules", "matchPolicy"},
    ADMISSION + "NamedRuleWithOperations": {"apiGroups", "apiVersions", "operations", "resources", "scope"},
}
PROJECTIONS = {
    "Pod": POD_SPEC,
    "Deployment": {
        **TEMPLATE, **SELECTOR,
        "io.k8s.api.apps.v1.DeploymentSpec": {
            "replicas", "selector", "template", "minReadySeconds", "progressDeadlineSeconds",
            "revisionHistoryLimit", "paused",
        },
    },
    "Job": {
        **TEMPLATE,
        "io.k8s.api.batch.v1.JobSpec": {"template", "backoffLimit", "completions", "parallelism", "suspend", "ttlSecondsAfterFinished"},
    },
    "Service": {
        CORE + "ServiceSpec": {"type", "selector", "ports", "clusterIP", "publishNotReadyAddresses"},
        CORE + "ServicePort": {"name", "port", "targetPort", "protocol", "appProtocol"},
    },
    "NetworkPolicy": {
        **SELECTOR,
        NET + "NetworkPolicySpec": {"podSelector", "policyTypes", "ingress", "egress"},
        NET + "NetworkPolicyPeer": {"podSelector", "namespaceSelector"},
    },
    "HorizontalPodAutoscaler": {
        AUTO + "HorizontalPodAutoscalerSpec": {"scaleTargetRef", "minReplicas", "maxReplicas", "metrics", "behavior"},
        AUTO + "HPAScalingRules": {"policies", "selectPolicy", "stabilizationWindowSeconds"},
        AUTO + "MetricSpec": {"type", "resource"},
        AUTO + "MetricTarget": {"type", "averageUtilization"},
    },
    "ValidatingAdmissionPolicy": {
        **MATCH,
        ADMISSION + "ValidatingAdmissionPolicySpec": {"matchConstraints", "failurePolicy", "validations", "matchConditions", "variables", "auditAnnotations"},
        ADMISSION + "Validation": {"expression", "message", "reason"},
    },
    "StatefulSet": {
        **TEMPLATE, **SELECTOR,
        "io.k8s.api.apps.v1.StatefulSetSpec": {
            "replicas", "selector", "template", "serviceName", "minReadySeconds",
            "revisionHistoryLimit", "podManagementPolicy",
        },
    },
    "DaemonSet": {
        **TEMPLATE, **SELECTOR,
        "io.k8s.api.apps.v1.DaemonSetSpec": {
            "selector", "template", "minReadySeconds", "revisionHistoryLimit",
        },
    },
    "CronJob": {
        **TEMPLATE,
        "io.k8s.api.batch.v1.CronJobSpec": {
            "schedule", "jobTemplate", "concurrencyPolicy", "failedJobsHistoryLimit",
            "successfulJobsHistoryLimit", "suspend", "startingDeadlineSeconds", "timeZone",
        },
        "io.k8s.api.batch.v1.JobTemplateSpec": {"spec"},
        "io.k8s.api.batch.v1.JobSpec": {"template", "backoffLimit", "completions", "parallelism", "suspend", "ttlSecondsAfterFinished"},
    },
    "Ingress": {
        NET + "IngressBackend": {"service"},
    },
    "PersistentVolumeClaim": {
        **SELECTOR,
        CORE + "PersistentVolumeClaimSpec": {
            "accessModes", "resources", "storageClassName", "volumeMode", "selector",
        },
    },
    "PodDisruptionBudget": SELECTOR,
    "ValidatingAdmissionPolicyBinding": {
        **MATCH,
        ADMISSION + "ValidatingAdmissionPolicyBindingSpec": {"policyName", "validationActions", "matchResources"},
    },
}

# The source-level union is checked before narrowing; no caller-defined schema.
QUANTITY = "io.k8s.apimachinery.pkg.api.resource.Quantity"
INT_OR_STRING = "io.k8s.apimachinery.pkg.util.intstr.IntOrString"


def refine(kind, props, require_fields, enum_field):
    if kind not in NEW_KINDS:
        return
    spec = props["spec"]
    fields = spec["properties"]

    def require(node, *names):
        require_fields(node, *names)

    def enum(node, field, values):
        enum_field(node, field, values)

    def pod(node, restart):
        require(node, "containers")
        container = node["properties"]["containers"]["items"]
        require(container, "image")
        enum(container, "imagePullPolicy", ["Always", "IfNotPresent", "Never"])
        enum(container["properties"]["ports"]["items"], "protocol", ["TCP", "UDP", "SCTP"])
        enum(node, "restartPolicy", restart)

    if kind == "Pod":
        pod(spec, ["Always", "OnFailure", "Never"])
    elif kind in {"Deployment", "Job", "StatefulSet", "DaemonSet"}:
        template = fields["template"]
        require(template, "spec")
        pod(template["properties"]["spec"], ["Never", "OnFailure"] if kind == "Job" else ["Always"])
        if kind != "Job":
            require(template, "metadata")
            require(template["properties"]["metadata"], "labels")
            require(fields["selector"], "matchLabels")
            if kind == "StatefulSet":
                require(spec, "serviceName")
                enum(spec, "podManagementPolicy", ["OrderedReady", "Parallel"])
        else:
            require(template["properties"]["spec"], "restartPolicy")
    elif kind == "CronJob":
        enum(spec, "concurrencyPolicy", ["Allow", "Forbid", "Replace"])
        job = fields["jobTemplate"]
        require(job, "spec")
        template = job["properties"]["spec"]["properties"]["template"]
        require(template, "spec")
        pod(template["properties"]["spec"], ["Never", "OnFailure"])
        require(template["properties"]["spec"], "restartPolicy")
    elif kind == "Ingress":
        def backend(node):
            require(node, "service")
            require(node["properties"]["service"], "port")
        backend(fields["defaultBackend"])
        rule = fields["rules"]["items"]
        require(rule, "http")
        path = rule["properties"]["http"]["properties"]["paths"]["items"]
        require(path, "path")
        enum(path, "pathType", ["Exact", "Prefix", "ImplementationSpecific"])
        backend(path["properties"]["backend"])
    elif kind == "PersistentVolumeClaim":
        require(spec, "accessModes", "resources")
        fields["accessModes"]["items"]["enum"] = ["ReadWriteOnce", "ReadOnlyMany", "ReadWriteMany", "ReadWriteOncePod"]
        enum(spec, "volumeMode", ["Filesystem", "Block"])
        require(fields["resources"], "requests")
    elif kind == "PodDisruptionBudget":
        require(spec, "selector")
        enum(spec, "unhealthyPodEvictionPolicy", ["IfHealthyBudget", "AlwaysAllow"])
    elif kind == "Service":
        require(spec, "ports", "selector")
        enum(spec, "type", ["ClusterIP"])
        enum(fields["ports"]["items"], "protocol", ["TCP", "UDP", "SCTP"])
    elif kind == "NetworkPolicy":
        require(spec, "podSelector", "policyTypes")
        fields["policyTypes"]["items"]["enum"] = ["Ingress", "Egress"]
        for direction in ("ingress", "egress"):
            port = fields[direction]["items"]["properties"]["ports"]["items"]
            enum(port, "protocol", ["TCP", "UDP", "SCTP"])
    elif kind == "HorizontalPodAutoscaler":
        require(spec, "metrics", "minReplicas")
        target = fields["scaleTargetRef"]
        require(target, "apiVersion")
        enum(target, "apiVersion", ["apps/v1"])
        enum(target, "kind", ["Deployment", "StatefulSet"])
        metric = fields["metrics"]["items"]
        require(metric, "resource")
        enum(metric, "type", ["Resource"])
        resource = metric["properties"]["resource"]
        enum(resource, "name", ["cpu", "memory"])
        target = resource["properties"]["target"]
        require(target, "averageUtilization")
        enum(target, "type", ["Utilization"])
        for direction in ("scaleUp", "scaleDown"):
            rules = fields["behavior"]["properties"][direction]
            enum(rules, "selectPolicy", ["Max", "Min", "Disabled"])
            enum(rules["properties"]["policies"]["items"], "type", ["Pods", "Percent"])
    elif kind in NEW_CLUSTER_KINDS:
        def match(node, required):
            if required:
                require(node, "resourceRules")
            enum(node, "matchPolicy", ["Exact", "Equivalent"])
            rule = node["properties"]["resourceRules"]["items"]
            require(rule, "apiGroups", "apiVersions", "operations", "resources", "scope")
            rule["properties"]["operations"]["items"]["enum"] = ["CREATE", "UPDATE", "DELETE", "CONNECT", "*"]
            enum(rule, "scope", ["Namespaced", "Cluster", "*"])

        if kind == "ValidatingAdmissionPolicy":
            require(spec, "matchConstraints", "validations", "failurePolicy")
            enum(spec, "failurePolicy", ["Fail", "Ignore"])
            match(fields["matchConstraints"], True)
            enum(fields["validations"]["items"], "reason", ["Unauthorized", "Forbidden", "Invalid", "RequestEntityTooLarge"])
        else:
            require(spec, "policyName", "validationActions")
            fields["validationActions"]["items"]["enum"] = ["Deny", "Warn", "Audit"]
            match(fields["matchResources"], False)
