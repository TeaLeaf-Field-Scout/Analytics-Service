import type {
  OpenAPIObject,
  OperationObject,
  ResponseObject,
  SchemaObject,
} from "@nestjs/swagger";
import { describeEstateExport } from "./estate-export-document.js";

function generate() {
  const baseline: OpenAPIObject = {
    openapi: "3.0.0",
    info: { title: "Test contract", version: "1" },
    paths: {
      "/api/v1/analytics/estates/export": { post: { responses: {} } },
      "/api/v1/analytics/estates": {
        get: { responses: { "503": { description: "Unavailable" } } },
      },
      "/analytics/estates": {
        get: { responses: { "503": { description: "Unavailable" } } },
      },
      "/existing": { get: { operationId: "existing", responses: {} } },
    },
    components: {
      schemas: {
        estates: { type: "object", required: ["meta", "rows", "totals"] },
      },
    },
  };
  describeEstateExport(baseline);
  const op = baseline.paths["/api/v1/analytics/estates/export"]
    .post as OperationObject;
  return { baseline, op };
}

describe("Estate Overview audit and binary OpenAPI metadata", () => {
  it("keeps export fields and filter defaults aligned to the implemented body", () => {
    const { baseline, op } = generate();
    const schemas = baseline.components?.schemas;
    expect(op.operationId).toBe("createEstateOverviewExport");
    expect(schemas?.estateExportRequest).toMatchObject({
      required: ["format", "version", "viewToken"],
      additionalProperties: false,
      properties: {
        format: { enum: ["pdf", "xlsx"] },
        version: { pattern: "^[A-Za-z0-9_-]{1,40}$" },
        filters: { $ref: "#/components/schemas/estateExportFilters" },
      },
    });
    expect(schemas?.estateExportFilters).toMatchObject({
      additionalProperties: false,
      properties: {
        period: { enum: ["7", "30", "90", "custom"], default: "30" },
        sort: {
          enum: ["name", "totalObservations", "awaitingReview", "verified"],
          default: "name",
        },
        direction: { enum: ["asc", "desc"], default: "asc" },
        from: { format: "date" },
        to: { format: "date" },
        query: { pattern: "^\\s*$" },
      },
    });
    expect(JSON.stringify(op.requestBody)).toContain(
      "<server-issued-view-token>",
    );
  });

  it("documents optional read proof while requiring bearer on export only", () => {
    const { baseline, op } = generate();
    expect(op.security).toEqual([{ syntheticReporting: [] }]);
    expect(
      baseline.components?.securitySchemes?.syntheticReporting,
    ).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    const estates = baseline.components?.schemas?.estates as SchemaObject;
    expect(estates.required).toEqual(["meta", "rows", "totals"]);
    expect(estates.properties?.viewToken).toMatchObject({
      description: expect.stringContaining("120 seconds"),
    });
    expect(baseline.paths["/api/v1/analytics/estates"].get?.security).toEqual([
      {},
      { syntheticReporting: [] },
    ]);
    expect(baseline.paths["/existing"].get).toEqual({
      operationId: "existing",
      responses: {},
    });
  });

  it("documents both binary types, response headers and audit-before-delivery", () => {
    const { op } = generate();
    const success = op.responses["200"] as ResponseObject;
    expect(success.content).toEqual({
      "application/pdf": { schema: { type: "string", format: "binary" } },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
        schema: { type: "string", format: "binary" },
      },
    });
    expect(Object.keys(success.headers ?? {}).sort()).toEqual([
      "Cache-Control",
      "Content-Disposition",
      "Content-Length",
      "X-Content-Type-Options",
      "x-correlation-id",
    ]);
    expect(op.description).toContain("audit commit before sending");
    expect(op.description).toContain("Reconcile an uncertain commit");
  });

  it("documents runtime error statuses and both audit-failure codes", () => {
    const { op } = generate();
    expect(Object.keys(op.responses).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "409",
      "413",
      "422",
      "429",
      "500",
      "503",
    ]);
    const examples = (op.responses["503"] as ResponseObject).content?.[
      "application/json"
    ].examples;
    expect(Object.keys(examples ?? {})).toEqual([
      "EXPORT_UNAVAILABLE",
      "ANALYTICS_UNAVAILABLE",
      "AUDIT_UNAVAILABLE",
      "AUDIT_COMMIT_UNCERTAIN",
    ]);
    for (const code of ["401", "409", "413", "422", "503"]) {
      expect(
        (op.responses[code] as ResponseObject).content?.["application/json"]
          .schema,
      ).toEqual({
        $ref: "#/components/schemas/reportError",
      });
    }
  });
});
