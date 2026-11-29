import { diagnosticReport, TimonelError, type DiagnosticReport } from '../contracts/diagnostics.js';
import type { ChartLock } from '../registry/lock.js';
import { CachedChart } from '../registry/cache.js';
import { ValueSchema } from '../type-system/schema.js';
import { applySupplementalContracts, type SupplementalContract } from '../type-system/contracts.js';
import { validateValues } from '../type-system/validate.js';
import type { ValuesValidationReport } from '../type-system/validation-model.js';
import type { ResolvedChartSource } from './source.js';

function invalid(): never {
  throw new TimonelError('INVALID_INPUT');
}

const importedToken = Symbol('imported-chart');
export let createImportedChart: (cached: CachedChart) => Promise<ImportedChart>;

/**
 * Verified chart content, exact source, dependency lock and schema coverage.
 * @remarks Original templates remain opaque. Incomplete coverage is not
 * permission to configure unknown values.
 */
export class ImportedChart {
  readonly #cached: CachedChart;
  /** Immutable admitted values schema, or explicit missing-schema evidence. */
  readonly schema: ValueSchema;
  /** Coverage report; incomplete schemas produce a non-success outcome. */
  readonly report: DiagnosticReport;

  private constructor(token: typeof importedToken, cached: CachedChart, schema: ValueSchema) {
    if (token !== importedToken) invalid();
    this.#cached = cached;
    this.schema = schema;
    this.report = diagnosticReport(schema.complete ? [] : ['INCOMPLETE_EVIDENCE']);
    Object.freeze(this);
  }

  static {
    createImportedChart = async (cached) => {
      if (!(cached instanceof CachedChart)) invalid();
      const schema = await ValueSchema.fromArchive(cached.readArchive(), cached.lock.source.digest);
      return new ImportedChart(importedToken, cached, schema);
    };
  }

  /** Test the private brand of an admitted import result. */
  static is(value: unknown): value is ImportedChart {
    return typeof value === 'object' && value !== null && #cached in value;
  }

  /** Exact pinned source metadata. */
  get source(): ResolvedChartSource {
    return this.#cached.lock.source;
  }

  /** Complete canonical dependency lock. */
  get lock(): ChartLock {
    return this.#cached.lock;
  }

  /** Return a defensive copy of the original archive. */
  readArchive(): Uint8Array {
    return this.#cached.readArchive();
  }

  /** Return a defensive copy of the original OCI manifest when present. */
  readManifest(): Uint8Array | undefined {
    return this.#cached.readManifest();
  }

  /**
   * Return an authoring view with explicit supplemental schema coverage.
   * @remarks Original chart bytes and lock remain unchanged. Reapply the
   * same contracts after offline replay; contracts are not embedded in the lock.
   */
  withContracts(contracts: readonly SupplementalContract[]): ImportedChart {
    return new ImportedChart(
      importedToken,
      this.#cached,
      applySupplementalContracts(this.schema, contracts),
    );
  }

  /** Validate supplied values without merging defaults or evaluating templates. */
  validate(values: unknown): Promise<ValuesValidationReport> {
    return validateValues(this.schema, values);
  }

  /** Serialize pins and coverage only, not bytes or credential material. */
  toJSON(): object {
    return {
      source: this.source,
      lock: this.lock,
      provenance: this.schema.provenance,
      unknownRegions: this.schema.unknownRegions,
      report: this.report,
    };
  }
}
