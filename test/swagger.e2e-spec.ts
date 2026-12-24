import { Test } from "@nestjs/testing";
import type { OpenAPIObject } from "@nestjs/swagger";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { REPORTS } from "../src/analytics/application/report-query.js";
import { configureSwagger } from "../src/analytics/presentation/openapi/swagger.js";

describe("Analytics documentation HTTP surface", () => {
  async function run(
    enabled: boolean,
    verify: (client: ReturnType<typeof request>) => Promise<void>,
  ) {
    vi.stubEnv("ANALYTICS_DATA_SOURCE", "fixture");
    vi.stubEnv("ANALYTICS_DB_ENABLED", "false");
    vi.stubEnv("ANALYTICS_POSTGRES_ORM", undefined);
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication();
    try {
      configureSwagger(app, {
        NODE_ENV: "test",
        ANALYTICS_SWAGGER_ENABLED: enabled ? "true" : undefined,
      });
      await app.init();
      await verify(request(app.getHttpServer()));
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  }
  it("serves the local UI and documents precisely the eighteen Analytics reads, export and service root", async () => {
    await run(true, async (client) => {
      await client.get("/api/docs").expect(200);
      await client.get("/api/docs/swagger-ui-bundle.js").expect(200);
      const response = await client.get("/api/docs-json").expect(200);
      const document = response.body as OpenAPIObject;
      const paths = [
        "/",
        ...REPORTS.flatMap((name) => [
          "/analytics/" + name,
          "/api/v1/analytics/" + name,
        ]),
        "/api/v1/analytics/estates/export",
      ];
      expect(Object.keys(document.paths).sort()).toEqual(paths.sort());
      const ids = Object.values(document.paths).map(
        ({ get, post }) => (get ?? post)?.operationId,
      );
      expect(ids.every(Boolean)).toBe(true);
      expect(new Set(ids).size).toBe(paths.length);
      expect(
        document.components?.securitySchemes?.syntheticReporting,
      ).toMatchObject({ type: "http", scheme: "bearer" });
      for (const match of response.text.matchAll(
        /"\$ref"\s*:\s*"#\/components\/schemas\/([^"]+)"/g,
      ))
        expect(document.components?.schemas?.[match[1]]).toBeDefined();
      expect(document.paths["/analytics/dashboard"].get?.parameters).toEqual(
        [],
      );
      expect(
        document.paths["/api/v1/analytics/freshness"].get?.parameters,
      ).toEqual([]);
    });
  });
  it("keeps both documentation endpoints closed when disabled and serves the existing API", async () => {
    await run(false, async (client) => {
      await client.get("/api/docs").expect(404);
      await client.get("/api/docs-json").expect(404);
      const result = await client.get("/analytics/dashboard").expect(200);
      expect(Object.keys(result.body as object).sort()).toEqual([
        "awaitingReview",
        "confirmedDiagnoses",
        "totalObservations",
        "verified",
      ]);
    });
  });
});
