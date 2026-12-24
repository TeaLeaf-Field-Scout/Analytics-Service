import type {
  OpenAPIObject,
  OperationObject,
  ResponseObject,
  SchemaObject,
} from "@nestjs/swagger";

const exportPath = "/api/v1/analytics/estates/export";
const bearer = "syntheticReporting";
const mediaTypes = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;
const identifier = (description: string): SchemaObject => ({
  type: "string",
  minLength: 1,
  maxLength: 128,
  description: description + " No surrounding whitespace.",
});
const choice = (values: string[], defaultValue: string): SchemaObject => ({
  type: "string",
  enum: values,
  default: defaultValue,
});
const viewToken: SchemaObject = {
  type: "string",
  minLength: 1,
  maxLength: 512,
  description:
    "Opaque, server-issued proof of the displayed Estate Overview. It is bound to the report, trusted actor and scope, normalized filters, publication version and data revision. It expires after 120 seconds. A publication version alone is not a view token and this proof does not pin an immutable historical dataset.",
};
const filterSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  properties: {
    estateId: identifier("Authorized estate identifier."),
    divisionId: identifier(
      "Authorized division identifier. Must belong to estateId if both are given.",
    ),
    diseaseId: identifier("Existing disease catalog identifier."),
    query: {
      type: "string",
      maxLength: 128,
      pattern: "^\\s*$",
      description:
        "Omit or leave blank. Nonblank division-name or ID search is unsupported for export.",
    },
    period: choice(["7", "30", "90", "custom"], "30"),
    from: {
      type: "string",
      format: "date",
      description:
        "Required only for a custom period, as an inclusive Asia/Colombo calendar date.",
    },
    to: {
      type: "string",
      format: "date",
      description:
        "Required only for a custom period. Inclusive, not earlier than from, with a difference of fewer than 3660 days.",
    },
    sort: choice(
      ["name", "totalObservations", "awaitingReview", "verified"],
      "name",
    ),
    direction: choice(["asc", "desc"], "asc"),
  },
};
const requestRef = { $ref: "#/components/schemas/estateExportRequest" };
const errorRef = { $ref: "#/components/schemas/reportError" };
const syntheticFilters = { period: "30", sort: "name", direction: "asc" };
const correlation = {
  description:
    "Safe request correlation reference. Generated when absent or invalid.",
  schema: { type: "string" as const, pattern: "^[A-Za-z0-9_-]{1,128}$" },
};

function errors(
  description: string,
  messages: Record<string, string>,
): ResponseObject {
  return {
    description,
    headers: {
      "Cache-Control": {
        schema: { type: "string", enum: ["private, no-store"] },
      },
      "x-correlation-id": correlation,
    },
    content: {
      "application/json": {
        schema: errorRef,
        examples: Object.fromEntries(
          Object.entries(messages).map(([code, message]) => [
            code,
            {
              value: {
                error: { code, message, correlationId: "analytics-example" },
              },
            },
          ]),
        ),
      },
    },
  };
}

const unauthorized = errors("Missing or invalid synthetic credential.", {
  AUTHENTICATION_REQUIRED: "A synthetic trial session is required.",
});

function annotateRead(document: OpenAPIObject, path: string) {
  const read = document.paths[path]?.get;
  if (!read) throw new Error("Estate Overview GET missing from OpenAPI.");
  read.security = [{}, { [bearer]: [] }];
  read.description +=
    " In enabled local reporting mode, explicitly supply the administrator-issued synthetic bearer to receive the scoped report and its optional viewToken. An ordinary practice read does not supply export proof. Refresh and review changed data before exporting again.";
  read.responses["401"] = unauthorized;
  read.responses["503"] = errors(
    "The requested practice report is unavailable.",
    {
      ANALYTICS_UNAVAILABLE:
        "The local Analytics database report is unavailable.",
      EXPORT_UNAVAILABLE: "The synthetic report is unavailable.",
    },
  );
}

export function describeEstateExport(document: OpenAPIObject): void {
  const operation = document.paths[exportPath]?.post;
  const schemas = document.components?.schemas;
  const estates = schemas?.estates;
  if (
    !operation ||
    !schemas ||
    !estates ||
    "$ref" in estates ||
    !document.components
  )
    throw new Error(
      "Expected Estate Overview documentation targets are missing.",
    );

  document.components.securitySchemes = {
    ...document.components.securitySchemes,
    [bearer]: {
      type: "http",
      scheme: "bearer",
      description:
        "Administrator-issued opaque synthetic development bearer. Supply only the issued credential in Swagger Authorize. Fixture login does not supply it. This is not JWT or production Identity.",
    },
  };
  estates.properties = { ...estates.properties, viewToken };
  schemas.estateExportFilters = filterSchema;
  schemas.estateExportRequest = {
    type: "object",
    required: ["format", "version", "viewToken"],
    additionalProperties: false,
    properties: {
      format: { type: "string", enum: ["pdf", "xlsx"] },
      version: {
        type: "string",
        pattern: "^[A-Za-z0-9_-]{1,40}$",
        description: "The displayed Estate Overview meta.snapshotId.",
      },
      viewToken,
      filters: { $ref: "#/components/schemas/estateExportFilters" },
    },
  };
  annotateRead(document, "/api/v1/analytics/estates");
  annotateRead(document, "/analytics/estates");

  Object.assign(operation, {
    tags: ["Analytics v1"],
    operationId: "createEstateOverviewExport",
    summary: "Download an audited Estate Overview export",
    description:
      "Local synthetic development only. Use an authorized Estate Overview GET and copy its viewToken, meta.snapshotId and matching applied filters. Pending form edits and pagination are not exported. The file includes the complete authorized filtered result, subject to resource limits. The service validates actor, scope, filters and proof against a consistent report revision, generates the selected artifact, and confirms the mandatory PostgreSQL audit commit before sending successful file headers or bytes. Failed or uncertain commits prevent file delivery. Reconcile an uncertain commit before another attempt. No automatic retry or exactly-once guarantee applies. ready_for_delivery describes the committed backend audit state and does not prove receipt or disk persistence. Every successful request adds an audit event. Use a disposable environment for Try it out.",
    security: [{ [bearer]: [] }],
    parameters: [
      {
        in: "header",
        name: "x-correlation-id",
        required: false,
        ...correlation,
      },
    ],
    requestBody: {
      required: true,
      description:
        "JSON body up to 4096 bytes. Examples require a fresh authorized view token.",
      content: {
        "application/json": {
          schema: requestRef,
          examples: Object.fromEntries(
            ["pdf", "xlsx"].map((format) => [
              format,
              {
                summary:
                  format === "pdf"
                    ? "Synthetic PDF"
                    : "Synthetic Excel workbook",
                value: {
                  format,
                  version: "practice-v1",
                  viewToken: "<server-issued-view-token>",
                  filters: syntheticFilters,
                },
              },
            ]),
          ),
        },
      },
    },
    responses: {
      "200": {
        description:
          "Audited binary attachment. Content-Type is determined by the requested format.",
        content: Object.fromEntries(
          mediaTypes.map((media) => [
            media,
            { schema: { type: "string", format: "binary" } },
          ]),
        ),
        headers: {
          "Content-Disposition": {
            description:
              "Server-generated ASCII attachment basename for the requested format, with UTC generation date.",
            schema: {
              type: "string",
              example: 'attachment; filename="estate-overview-20261204.pdf"',
            },
          },
          "Content-Length": {
            description: "Number of bytes in the delivered file.",
            schema: { type: "integer", minimum: 1 },
          },
          "Cache-Control": {
            schema: { type: "string", enum: ["private, no-store"] },
          },
          "X-Content-Type-Options": {
            schema: { type: "string", enum: ["nosniff"] },
          },
          "x-correlation-id": correlation,
        },
      },
      "400": errors(
        "Invalid JSON request, field, format, filter or missing or invalid view token.",
        {
          VALIDATION_ERROR: "Division-name search is unavailable for export.",
        },
      ),
      "401": unauthorized,
      "403": errors(
        "Synthetic role or requested estate or division scope is not authorized.",
        {
          FORBIDDEN: "The requested scope is not authorized.",
        },
      ),
      "409": errors(
        "The proof expired, the selected version is unavailable or the bound view changed.",
        {
          SNAPSHOT_EXPIRED: "The displayed report changed or expired.",
        },
      ),
      "413": errors("Inbound JSON exceeds the 4096-byte parser limit.", {
        REQUEST_TOO_LARGE: "The export request is too large.",
      }),
      "422": errors(
        "Empty data, unsupported PDF text or a dataset or generated artifact limit.",
        {
          EXPORT_EMPTY: "The report has no matching data.",
          UNSUPPORTED_EXPORT_TEXT:
            "The selected format cannot represent the report text.",
          EXPORT_LIMIT_EXCEEDED: "The report exceeds the export limit.",
        },
      ),
      "429": errors(
        "Two active exports globally or four admissions per actor in a rolling 60-second window.",
        {
          EXPORT_BUSY: "Export is busy.",
          EXPORT_RATE_LIMITED: "Export rate limit reached.",
        },
      ),
      "500": errors("Unexpected export or renderer failure.", {
        INTERNAL_ERROR: "The report could not be rendered.",
      }),
      "503": errors(
        "Export, data source or mandatory audit unavailable, or audit outcome uncertain.",
        {
          EXPORT_UNAVAILABLE: "Synthetic exports are unavailable.",
          ANALYTICS_UNAVAILABLE:
            "The local Analytics database report is unavailable.",
          AUDIT_UNAVAILABLE: "The audit could not be recorded.",
          AUDIT_COMMIT_UNCERTAIN: "The audit outcome could not be confirmed.",
        },
      ),
    },
  } satisfies OperationObject);
}
