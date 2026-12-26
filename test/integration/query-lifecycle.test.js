const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { recordRequest, settle } = require("../helpers/request-fixture");
const { execFileSync } = require("node:child_process");
const { ExplorerStore, buildSerializerCode } = require("../../lib/explorer-store");
function kernel() {
  const requests = [];
  return {
    language: "python",
    requests,
    request(specification) {
      return recordRequest(this, specification);
    },
    generation: 0,
    onDidChangeGeneration: () => ({
      dispose() {},
    }),
  };
}
function finish(request, value) {
  request.receive({
    output_type: "stream",
    name: "stdout",
    text: JSON.stringify(value) + "\n",
  });
  request.receive({
    output_type: "status",
    execution_state: "idle",
  });
}
describe("explorer query lifetime", () => {
  it("assembles a large snapshot split across arbitrary stdout chunks", async () => {
    const store = new ExplorerStore();
    const source = kernel();
    store.load(source, "data");
    await settle();
    const payload = {
      kind: "list",
      columns: ["value"],
      rows: Array.from(
        {
          length: 1000,
        },
        (_, index) => [index],
      ),
    };
    const json = JSON.stringify(payload) + "\n";
    for (let offset = 0; offset < json.length; offset += 137) {
      source.requests[0].receive({
        output_type: "stream",
        name: "stdout",
        text: json.slice(offset, offset + 137),
      });
      await settle();
    }
    assert.equal(store.loading, true);
    source.requests[0].receive({
      output_type: "status",
      execution_state: "idle",
    });
    await settle();
    assert.deepEqual(store.payload, payload);
    assert.equal(store.loading, false);
  });
  it("keeps the newest expression when an older query completes later", async () => {
    const store = new ExplorerStore();
    const source = kernel();
    store.load(source, "old");
    await settle();
    store.loadExpression("new");
    await settle();
    finish(source.requests.at(-1), {
      kind: "scalar",
      repr: "new result",
    });
    await settle();
    finish(source.requests[0], {
      kind: "scalar",
      repr: "old result",
    });
    await settle();
    assert.equal(store.payload.repr, "new result");
  });
  it("ignores replies after reset or a kernel switch", async () => {
    const store = new ExplorerStore();
    const previous = kernel();
    store.load(previous, "old");
    await settle();
    store.reset();
    await settle();
    finish(previous.requests[0], {
      kind: "scalar",
      repr: "late",
    });
    await settle();
    assert.equal(store.payload, null);
    store.load(previous, "old");
    await settle();
    store.adoptKernel(kernel());
    await settle();
    finish(previous.requests[1], {
      kind: "scalar",
      repr: "late",
    });
    await settle();
    assert.equal(store.payload, null);
  });
  it("reports incomplete output and releases loading instead of waiting forever", async () => {
    const store = new ExplorerStore();
    const source = kernel();
    store.load(source, "data");
    await settle();
    source.requests[0].receive({
      output_type: "stream",
      name: "stdout",
      text: "{partial",
    });
    await settle();
    source.requests[0].receive({
      output_type: "status",
      execution_state: "idle",
    });
    await settle();
    assert.equal(store.loading, false);
    assert.ok(store.error.includes("complete data snapshot"));
  });
  it("contains synchronous transport errors", async () => {
    const store = new ExplorerStore();
    store.load(
      {
        language: "python",
        request() {
          throw new Error("connection gone");
        },
        generation: 0,
        onDidChangeGeneration: () => ({
          dispose() {},
        }),
      },
      "data",
    );
    await settle();
    assert.equal(store.loading, false);
    assert.equal(store.error, "connection gone");
  });
  it("accepts a snapshot after the evaluated expression prints other output", async () => {
    const store = new ExplorerStore();
    const source = kernel();
    store.load(source, "print('loading'); data");
    await settle();
    source.requests[0].receive({
      output_type: "stream",
      name: "stdout",
      text: "loading\n",
    });
    await settle();
    finish(source.requests[0], {
      kind: "scalar",
      repr: "42",
    });
    await settle();
    assert.equal(store.payload.repr, "42");
  });
  it("requests full statistics only when the summary view is selected", async () => {
    const store = new ExplorerStore();
    const source = kernel();
    store.load(source, "data");
    await settle();
    assert.ok(source.requests[0].code.includes("INCLUDE_SUMMARY = False"));
    finish(source.requests[0], {
      kind: "dataframe",
      columns: ["value"],
      rows: [[1]],
    });
    await settle();
    store.setViewMode("summary");
    await settle();
    assert.ok(source.requests[1].code.includes("INCLUDE_SUMMARY = True"));
  });
});
function findPython() {
  // Live interpreter tests are explicitly enabled in disposable integration CI.
  if (process.env.LUMINE_TEST_LIVE_PYTHON !== "true") return null;
  for (const candidate of ["python", "python3"]) {
    try {
      if (
        /Python 3/.test(
          execFileSync(candidate, ["--version"], {
            windowsHide: true,
            encoding: "utf8",
            timeout: 10000,
          }),
        )
      )
        return candidate;
    } catch {}
  }
  throw new Error("Live Python integration was enabled, but Python 3 is unavailable.");
}
const python = findPython();

function serialize(setup, expression, includeSummary = false) {
  const harness = `import io, json, contextlib\n${setup}\nbuf = io.StringIO()\nwith contextlib.redirect_stdout(buf):\n    exec(${JSON.stringify(buildSerializerCode(expression, includeSummary))})\nprint(buf.getvalue())\n`;
  return JSON.parse(
    execFileSync(python, ["-c", harness], {
      windowsHide: true,
      encoding: "utf8",
      timeout: 30000,
    }),
  );
}
if (python)
  describe("bounded Python explorer serialization", () => {
    it("slices a tuple before iterating instead of materializing the whole input", async () => {
      const payload = serialize(
        "class BoundedTuple(tuple):\n    def __iter__(self):\n        raise RuntimeError('whole tuple iteration')\ndata = BoundedTuple(range(2000))",
        "data",
      );
      assert.equal(payload.kind, "list");
      assert.equal(payload.rows.length, 1000);
      assert.equal(payload.total_rows, 2000);
    });
    it("stops dictionary iteration at the displayed row limit", async () => {
      const payload = serialize(
        "class BoundedDict(dict):\n    def items(self):\n        for i in range(2000):\n            if i >= 1000:\n                raise RuntimeError('read beyond displayed rows')\n            yield i, i\ndata = BoundedDict.fromkeys(range(2000))",
        "data",
      );
      assert.equal(payload.kind, "dict");
      assert.equal(payload.rows.length, 1000);
      assert.equal(payload.total_rows, 2000);
    });
    it("keeps duplicate dataframe columns aligned with their displayed rows", async (t) => {
      try {
        execFileSync(python, ["-c", "import pandas"], {
          windowsHide: true,
          timeout: 10000,
        });
        await settle();
      } catch {
        t.skip("pandas is not installed in the available Python interpreter");
        await settle();
        return;
      }
      const payload = serialize(
        "import pandas as pd\ndata = pd.DataFrame([[1,2]], columns=['value','value'])",
        "data",
      );
      assert.equal(payload.kind, "dataframe");
      assert.deepEqual(payload.columns, ["value", "value"]);
      assert.deepEqual(payload.rows, [[1, 2]]);
      assert.equal(payload.summary, undefined);
    });
    it("keeps full-data statistics available when explicitly requested", async (t) => {
      try {
        execFileSync(python, ["-c", "import pandas"], {
          windowsHide: true,
          timeout: 10000,
        });
        await settle();
      } catch {
        t.skip("pandas is not installed in the available Python interpreter");
        await settle();
        return;
      }
      const payload = serialize(
        "import pandas as pd\ndata = pd.DataFrame({'value': range(1500)})",
        "data",
        true,
      );
      assert.equal(payload.rows.length, 1000);
      assert.equal(payload.summary.rows[0][payload.summary.stats.indexOf("count")], 1500);
      assert.equal(payload.summary.rows[0][payload.summary.stats.indexOf("mean")], 749.5);
    });
    it("renders zero-dimensional NumPy arrays as scalar values", async (t) => {
      try {
        execFileSync(python, ["-c", "import numpy"], {
          windowsHide: true,
          timeout: 10000,
        });
        await settle();
      } catch {
        t.skip("NumPy is not installed in the available Python interpreter");
        await settle();
        return;
      }
      const payload = serialize("import numpy as np\ndata = np.array(42)", "data");
      assert.equal(payload.kind, "scalar");
      assert.equal(payload.repr, "42");
    });
  });
