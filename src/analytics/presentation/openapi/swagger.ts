import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { describeAnalytics } from "./report-operations.js";

import { describeEstateExport } from "./estate-export-document.js";

export function swaggerEnabled(env: NodeJS.ProcessEnv): boolean {
  return (
    env.ANALYTICS_SWAGGER_ENABLED === "true" &&
    (env.NODE_ENV === "development" || env.NODE_ENV === "test")
  );
}

export function configureSwagger(
  app: INestApplication,
  env: NodeJS.ProcessEnv,
): boolean {
  if (!swaggerEnabled(env)) return false;

  const options = new DocumentBuilder()
    .setTitle("TeaLeaf Field Scout — Analytics API")
    .setDescription(
      "Estate Manager and Analytics Service. Local synthetic development scope. Production Identity integration is pending.",
    )
    .setVersion("1")
    .addServer("/")
    .addTag("Analytics v1", "Canonical reporting endpoints.")
    .addTag("Compatibility", "Existing aliases and the legacy dashboard.")
    .addTag("Service", "Service root.")
    .build();
  const document = SwaggerModule.createDocument(app, options);
  describeAnalytics(document);
  describeEstateExport(document);
  SwaggerModule.setup("api/docs", app, document, {
    jsonDocumentUrl: "/api/docs-json",
    raw: ["json"],
    swaggerOptions: { validatorUrl: null, persistAuthorization: false },
  });
  return true;
}
