// Jest setup for StudioSabha (CS445 Testing Milestone).
// next/jest compiles TypeScript with Next's own SWC compiler, so no Babel or
// ts-jest is needed. In test mode it does NOT load .env.local, so the tests
// never see real Supabase, Square or Resend keys.
const nextJest = require("next/jest");

const createJestConfig = nextJest({ dir: "./" });

module.exports = createJestConfig({
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/**/*.test.ts"],
  // Same "@/..." import alias as tsconfig.json.
  moduleNameMapper: { "^@/(.*)$": "<rootDir>/$1" },
  // Only report coverage for the code under test.
  collectCoverageFrom: [
    "lib/types.ts",
    "app/api/checkout/route.ts",
    "app/api/webhooks/square/route.ts",
    "app/api/contact/route.ts",
    "app/admin/order-actions.ts",
    "lib/holds.ts",
    "lib/email-templates.ts",
  ],
});
