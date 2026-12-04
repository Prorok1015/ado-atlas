// Source files kept in the repo (and unit-tested) but deliberately not loaded by
// index.html / background.js and not packaged by tools/build.js. This release ships
// ADO only, with no usage telemetry and no hosted (licensed) AI.
module.exports = [
  "src/core/api/github-provider.js",
  "src/core/api/linear-provider.js",
  "src/core/analytics.js",
  "src/ai/hosted-cloud-provider.js",
];
