const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const manifest = require(path.join(__dirname, "../..", "package.json"));

describe("the manifest's bootstrap contract", () => {
  it("exposes a method for every service it declares", () => {
    const main = require(path.join(__dirname, "../..", manifest.main));
    const declared = [
      ...Object.values(manifest.providedServices || {}),
      ...Object.values(manifest.consumedServices || {}),
    ].flatMap((service) => Object.values(service.versions));

    assert.ok(declared.length > 0);
    for (const method of declared) {
      assert.equal(typeof main[method], "function");
    }
  });
});
