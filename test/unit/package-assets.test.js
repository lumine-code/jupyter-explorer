const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const manifest = require(path.join(__dirname, "../..", "package.json"));

describe("the manifest's bootstrap contract", () => {
  it("publishes its explorer service without lifecycle metadata", () => {
    assert.ok(Object.keys(manifest.providedServices).includes("jupyter.explorer"));
  });

  it("inherits shared grid tokens and renderer-owned structure", () => {
    const css = fs.readFileSync(path.join(__dirname, "../..", "styles", "main.css"), "utf8");
    assert.ok(!css.includes("--canvas-grid-"));
    assert.ok(!css.includes(".canvas-grid-"));
    assert.match(
      css,
      /\.jupyter-explorer \{[^}]*width: 100%;[^}]*background: var\(--base-background-color\);/,
    );
    assert.match(css, /\.jupyter-explorer \.explorer \{[^}]*width: 100%;[^}]*padding: 0;/);
    assert.match(css, /\.explorer-body \{[^}]*width: 100%;/);
    assert.match(css, /\.explorer-grid-view \{[^}]*width: 100%;/);
    assert.match(
      css,
      /\.explorer-canvas-wrap \{[^}]*width: 100%;[^}]*background: var\(--base-background-color\);/,
    );
  });
});
