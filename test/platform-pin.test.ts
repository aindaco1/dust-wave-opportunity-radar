import { it } from "vitest";
import { assertConsumerPin } from "@dustwave/test-core/consumer-pin";

it("pins the characterized shared packages and lockfile", () => {
  assertConsumerPin({ root: process.cwd(),
  "expectedCommit": "1052735303650a97137dfba6f9d95376f1a56f27",
  "packages": {
    "release-core": "0.7.2",
    "worker-core": "0.23.0",
    "test-core": "0.9.0"
  },
  "lockfiles": [
    {
      "path": "package-lock.json",
      "packages": {
        "shared/dust-wave-platform/packages/release-core": "0.7.2",
        "shared/dust-wave-platform/packages/test-core": "0.9.0",
        "shared/dust-wave-platform/packages/worker-core": "0.23.0"
      }
    }
  ]

  });
});
