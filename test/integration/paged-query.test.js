const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { recordRequest, settle } = require("../helpers/request-fixture");
const { execFileSync } = require("node:child_process");
const { backendCode, requestCode, fileExpression } = require("../../lib/kernel-query");
const { buildSerializerCode, ExplorerStore } = require("../../lib/explorer-store");
const { ExplorerCanvasGrid } = require("../../lib/explorer-grid");
const ExplorerSearchAdapter = require("../../lib/explorer-search");
const etch = require("@lumine-code/etch");
const Explorer = require("../../lib/explorer");
function findPython() {
  // Live interpreter tests are explicitly enabled in disposable integration CI.
  if (process.env.LUMINE_TEST_LIVE_PYTHON !== "true") return null;
  for (const command of [process.env.LUMINE_EXPLORER_TEST_PYTHON, "python", "python3"].filter(
    Boolean,
  )) {
    try {
      execFileSync(command, ["-c", "import sys; assert sys.version_info.major == 3"], {
        windowsHide: true,
        timeout: 10000,
      });
      return command;
    } catch {}
  }
  throw new Error("Live Python integration was enabled, but Python 3 is unavailable.");
}
const python = findPython();

function requireModule(module) {
  try {
    execFileSync(python, ["-c", `import ${module}`], {
      windowsHide: true,
      timeout: 10000,
    });
    return true;
  } catch {
    return false;
  }
}
function evaluate(setup, body) {
  const code = `${backendCode()}\n${setup}\nimport json\n${body}\n`;
  return JSON.parse(runPython(code));
}
function runPython(code) {
  return execFileSync(python, ["-"], {
    windowsHide: true,
    input: code,
    encoding: "utf8",
    timeout: 30000,
  });
}
if (python)
  describe("full-data explorer sessions in Python", () => {
    it("pages beyond the former row limit without evaluating the expression again", async () => {
      const code = `import json\ncalls = []\ndef make_data():\n    calls.append(1)\n    return list(range(12000))\n${buildSerializerCode("make_data()", false, "test")}\n${requestCode(
        {
          session: "test",
          action: "page",
          offset: 11500,
          limit: 200,
        },
      )}\nprint(json.dumps(len(calls)))\n`;
      const lines = runPython(code)
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(lines[0].row_count, 12000);
      assert.equal(lines[0].rows.length, 1000);
      assert.deepEqual(lines[0].rows.at(-1), [11999]);
      assert.deepEqual(lines[1].rows[0], [11500]);
      assert.equal(lines[1].rows.length, 200);
      assert.equal(lines[1].navmeta[0].accessor, "[11500]");
      assert.equal(lines[2], 1);
    });
    it("sorts all dataframe rows and keeps duplicate column positions and original drill targets", async (t) => {
      if (!requireModule("pandas"))
        return t.skip("pandas is not installed in the selected Python interpreter");
      const result = evaluate(
        "import pandas as pd\ndata = pd.DataFrame([[i, 3000-i] for i in range(3000)], columns=['value','value'])\n_jupyter_explorer_open('test', data, 'data')",
        `query = _jupyter_explorer_query({'session':'test','action':'query','sort':{'column':1,'direction':1}})\npage = _jupyter_explorer_query({'session':'test','action':'page','offset':0,'limit':2})\nprint(json.dumps({'query':query,'page':page}))`,
      );
      assert.equal(result.query.row_count, 3000);
      assert.deepEqual(result.query.columns, ["value", "value"]);
      assert.deepEqual(result.page.rows, [
        [2999, 1],
        [2998, 2],
      ]);
      assert.deepEqual(result.page.index, ["2999", "2998"]);
      assert.equal(result.page.navmeta[0].accessor, ".iloc[2999]");
    });
    it("combines full-data filters and computes exact null, distinct and histogram counts", async (t) => {
      if (!requireModule("pandas"))
        return t.skip("pandas is not installed in the selected Python interpreter");
      const result = evaluate(
        "import pandas as pd\ndata = pd.DataFrame({'n': range(5000), 'label': ['even' if i%2 == 0 else 'odd' for i in range(5000)], 'optional': [None if i%4 == 0 else i for i in range(5000)]})\n_jupyter_explorer_open('test', data, 'data')",
        `query = _jupyter_explorer_query({'session':'test','action':'query','filters':[{'column':0,'operator':'range','min':2000,'max':3999},{'column':1,'operator':'equals','value':'even'}]})\nprofile = _jupyter_explorer_query({'session':'test','action':'profile','column':2})\nprint(json.dumps({'query':query,'profile':profile}))`,
      );
      assert.equal(result.query.row_count, 1000);
      assert.deepEqual(result.query.rows[0], [2000, "even", null]);
      assert.equal(result.profile.total, 1000);
      assert.equal(result.profile.nulls, 500);
      assert.equal(result.profile.distinct, 500);
      assert.equal(result.profile.scope, "all-filtered-rows");
      assert.equal(
        result.profile.histogram.reduce((sum, bin) => sum + bin.count, 0),
        500,
      );
    });
    it("pages NumPy arrays and searches rows outside the chart sample", async (t) => {
      if (!requireModule("numpy"))
        return t.skip("numpy is not installed in the selected Python interpreter");
      const result = evaluate(
        "import numpy as np\ndata = np.arange(16000).reshape(8000,2)\n_jupyter_explorer_open('test', data, 'data')",
        `page = _jupyter_explorer_query({'session':'test','action':'page','offset':7000,'limit':2})\nsearch = _jupyter_explorer_query({'session':'test','action':'search','source':'^14002$'})\nprint(json.dumps({'page':page,'search':search}))`,
      );
      assert.deepEqual(result.page.rows, [
        [14000, 14001],
        [14002, 14003],
      ]);
      assert.deepEqual(result.search.matches, [
        {
          row: 7001,
          column: 0,
        },
      ]);
    });
    it("continues a search from a bounded slice and keeps full-view coordinates", () => {
      const result = evaluate(
        "_jupyter_explorer_open('test', list(range(40000)), 'data')",
        `first = _jupyter_explorer_query({'session':'test','action':'search','source':'^[0-9]+$', 'matchLimit': 1})\nlast = _jupyter_explorer_query({'session':'test','action':'search','source':'^39999$', 'offset':first['nextOffset']})\nprint(json.dumps({'first':first,'last':last}))`,
      );
      assert.deepEqual(result.first, {
        matches: [{ row: 0, column: 0 }],
        total: 32768,
        limited: true,
        nextOffset: 32768,
      });
      assert.deepEqual(result.last, {
        matches: [{ row: 39999, column: 0 }],
        total: 1,
        limited: false,
        nextOffset: null,
      });
    });
    it("keeps empty filtered views, null sorting, and session release well-defined", async () => {
      const result = evaluate(
        "_jupyter_explorer_open('test', [3,None,1,2], 'data')",
        `ordered = _jupyter_explorer_query({'session':'test','action':'query','sort':{'column':0,'direction':-1}})\nempty = _jupyter_explorer_query({'session':'test','action':'query','filters':[{'column':0,'operator':'range','min':50}]})\nprofile = _jupyter_explorer_query({'session':'test','action':'profile','column':0})\n_jupyter_explorer_query({'session':'test','action':'close'})\nprint(json.dumps({'ordered':ordered,'empty':empty,'profile':profile,'released':'test' not in _jupyter_explorer_sessions}))`,
      );
      assert.deepEqual(result.ordered.rows, [[3], [2], [1], [null]]);
      assert.ok(result.empty.row_count === 0);
      assert.deepEqual(result.empty.rows, []);
      assert.ok(result.profile.total === 0);
      assert.ok(result.profile.distinct === 0);
      assert.equal(result.released, true);
    });
    it("drops dataframe references across repeated drill-sized sessions", async (t) => {
      if (!requireModule("pandas"))
        return t.skip("pandas is not installed in the selected Python interpreter");
      const result = evaluate(
        "import pandas as pd, weakref, gc\nrefs = []",
        `for depth in range(20):\n    obj = pd.DataFrame({'n': range(2000)})\n    refs.append(weakref.ref(obj))\n    _jupyter_explorer_open(str(depth), obj, 'data')\n    del obj\n    _jupyter_explorer_query({'session':str(depth),'action':'page','offset':1500,'limit':2})\n    _jupyter_explorer_query({'session':str(depth),'action':'close'})\ngc.collect()\nprint(json.dumps({'live':sum(ref() is not None for ref in refs),'sessions':len(_jupyter_explorer_sessions)}))`,
      );
      assert.ok(result.live === 0);
      assert.ok(result.sessions === 0);
    });
    it("limits orphan sessions without evicting the most recently read table", () => {
      const result = evaluate(
        "for i in range(16):\n    _jupyter_explorer_open(str(i), [i], 'data')",
        `\n_jupyter_explorer_query({'session':'0','action':'page'})\n_jupyter_explorer_open('fresh', [99], 'data')\nprint(json.dumps({'size':len(_jupyter_explorer_sessions),'recent':'0' in _jupyter_explorer_sessions,'old':'1' in _jupyter_explorer_sessions}))`,
      );
      assert.deepEqual(result, { size: 16, recent: true, old: false });
    });
    it("opens Parquet, Feather, Arrow IPC files and streams without editor-side decoding", async (t) => {
      if (!requireModule("pyarrow"))
        return t.skip("pyarrow is not installed in the selected Python interpreter");
      const setup = `import pyarrow as pa, pyarrow.parquet as pq, pyarrow.feather as feather, tempfile, os\nfolder = tempfile.TemporaryDirectory()\ndata = pa.table({'n': list(range(2500)), 'tag': ['x']*2500})\npq.write_table(data, os.path.join(folder.name, 'data.parquet'))\nfeather.write_feather(data, os.path.join(folder.name, 'data.feather'))\nwith pa.OSFile(os.path.join(folder.name,'data.arrow'),'wb') as sink:\n    with pa.ipc.new_file(sink, data.schema) as writer:\n        writer.write_table(data)\nwith pa.OSFile(os.path.join(folder.name,'data.ipc'),'wb') as sink:\n    with pa.ipc.new_stream(sink, data.schema) as writer:\n        writer.write_table(data)\n`;
      const source = ["parquet", "feather", "arrow", "ipc"]
        .map((extension) => {
          const expression = fileExpression(`data.${extension}`).replaceAll(
            JSON.stringify(`data.${extension}`),
            `os.path.join(folder.name, 'data.${extension}')`,
          );
          return `exec(${JSON.stringify(buildSerializerCode(expression, false, extension))})\nprint(json.dumps(_jupyter_explorer_query({'session':'${extension}','action':'page','offset':2400,'limit':1})))`;
        })
        .join("\n");
      const lines = runPython(`${setup}\nimport json\n${source}`)
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      for (let index = 0; index < lines.length; index += 2) {
        assert.equal(lines[index].kind, "arrow");
        assert.equal(lines[index].row_count, 2500);
        assert.deepEqual(lines[index + 1].rows, [[2400, "x"]]);
      }
    });
  });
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
async function flushQueries() {
  for (let index = 0; index < 4; index++) await Promise.resolve();
}
function payload() {
  return {
    kind: "dataframe",
    paged: true,
    columns: ["n"],
    row_count: 10000,
    total_rows: 10000,
    rows: [[0], [9999]],
    row_slots: [0, 9999],
    sample_rows: 2,
    sampled: true,
    numeric_columns: ["n"],
  };
}
describe("paged explorer lifecycle", () => {
  let store;
  beforeEach(() => {
    store = new ExplorerStore();
  });
  afterEach(() => {
    store.reset();
  });
  it("adapts paging and row labels without mistaking the chart sample for the whole grid", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    const grid = new ExplorerCanvasGrid({
      payload: store.payload,
      fetchRows: store.fetchRows,
    });
    try {
      assert.equal(grid.rowCount, 10000);
      assert.equal(grid.memoryMode, false);
      const row = grid.rowAt(9200);
      await Promise.resolve();
      await Promise.resolve();
      finish(source.requests.at(-1), {
        rows: [[9200]],
        index: ["original-row"],
        navmeta: [
          {
            expandable: true,
            accessor: ".iloc[9200]",
          },
        ],
      });
      await settle();
      const record = await row;
      assert.deepEqual(record, [9200]);
      assert.equal(
        grid.options.formatRowHeader({
          windowRow: 9200,
          record,
        }),
        "original-row",
      );
    } finally {
      grid.destroy();
      await settle();
    }
  });
  it("ignores obsolete filter replies and releases the old kernel session", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    store.addFilter({
      column: 0,
      operator: "range",
      min: 100,
    });
    await settle();
    const old = source.requests.at(-1);
    store.addFilter({
      column: 0,
      operator: "range",
      min: 9000,
    });
    await settle();
    const current = source.requests.at(-1);
    finish(current, {
      ...payload(),
      row_count: 1000,
    });
    await settle();
    await Promise.resolve();
    await Promise.resolve();
    finish(old, {
      ...payload(),
      row_count: 9900,
    });
    await settle();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(store.payload.row_count, 1000);
    store.reset();
    await settle();
    assert.ok(source.requests.at(-1).code.includes('\\"action\\":\\"close\\"'));
  });
  it("does not apply an already-rejected filter error after a new expression starts loading", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    store.addFilter({
      column: 0,
      operator: "range",
      min: 100,
    });
    await settle();
    source.requests.at(-1).receive({
      output_type: "error",
      ename: "ValueError",
      evalue: "old filter",
    });
    // The transport promise has rejected, but its catch has not run yet.
    await settle();
    store.load(source, "newData");
    await settle();
    await flushQueries();
    assert.equal(store.currentExpression, "newData");
    assert.equal(store.loading, true);
    assert.equal(store.error, null);
    finish(source.requests.at(-1), {
      ...payload(),
      row_count: 25,
    });
    await settle();
    assert.equal(store.payload.row_count, 25);
    assert.equal(store.error, null);
  });
  it("does not apply a filter rejection when context changes after the request gate", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    store.addFilter({
      column: 0,
      operator: "range",
      min: 100,
    });
    await settle();
    source.requests.at(-1).receive({
      output_type: "error",
      ename: "ValueError",
      evalue: "old filter",
    });
    await settle();
    await Promise.resolve();
    store.load(source, "newData");
    await settle();
    await flushQueries();
    assert.equal(store.loading, true);
    assert.equal(store.error, null);
  });
  it("does not apply an already-rejected profile error after changing the profile column", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], {
      ...payload(),
      columns: ["n", "m"],
    });
    await settle();
    store.loadProfile();
    await settle();
    source.requests.at(-1).receive({
      output_type: "error",
      ename: "ValueError",
      evalue: "old profile",
    });
    await settle();
    store.setProfileColumn(1);
    await settle();
    store.loadProfile();
    await settle();
    await flushQueries();
    assert.equal(store.profileColumn, 1);
    assert.equal(store.profileLoading, true);
    assert.equal(store.profileError, null);
    finish(source.requests.at(-1), {
      column: 1,
      label: "m",
      total: 10000,
    });
    await settle();
    await flushQueries();
    assert.equal(store.profile.label, "m");
    assert.equal(store.profileError, null);
  });
  it("does not apply an already-resolved profile after changing the profile column", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], {
      ...payload(),
      columns: ["n", "m"],
    });
    await settle();
    store.loadProfile();
    await settle();
    finish(source.requests.at(-1), {
      column: 0,
      label: "n",
      total: 10000,
    });
    // The request's gate sees the old column as current. Its consumer still
    // must stand down if the user changes columns in the next microtask.
    await settle();
    await Promise.resolve();
    store.setProfileColumn(1);
    await settle();
    await flushQueries();
    assert.equal(store.profile, null);
    assert.equal(store.profileColumn, 1);
    assert.equal(store.profileLoading, false);
  });
  it("still reports a current filter failure", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    store.addFilter({
      column: 0,
      operator: "range",
      min: 100,
    });
    await settle();
    source.requests.at(-1).receive({
      output_type: "error",
      ename: "ValueError",
      evalue: "current filter",
    });
    await settle();
    await flushQueries();
    assert.equal(store.error, "ValueError: current filter");
    assert.equal(store.loading, false);
  });
  it("searches the kernel and drives grid navigation to matches beyond the sample", async (t) => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    const search = new ExplorerSearchAdapter(store);
    const reveal = t.mock.fn();
    store.activeGrid = {
      revealCell: reveal,
    };
    search.search({
      findPattern: "9200",
      getFindPatternRegex: () => /^9200$/,
    });
    await settle();
    finish(source.requests.at(-1), {
      matches: [
        {
          row: 9200,
          column: 0,
        },
      ],
      total: 1,
      limited: false,
    });
    await settle();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(search.getResultCount(), 1);
    search.selectNext();
    await settle();
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        reveal.mock.calls,
        [
          {
            row: 9200,
            column: 0,
          },
        ],
      ),
    );
    search.destroy();
    await settle();
  });
  it("does not restore obsolete search matches after clearing the find field", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    const search = new ExplorerSearchAdapter(store);
    search.search({
      findPattern: "9200",
      getFindPatternRegex: () => /^9200$/,
    });
    await settle();
    const previous = source.requests.at(-1);
    search.search({
      findPattern: "",
    });
    await settle();
    finish(previous, {
      matches: [
        {
          row: 9200,
          column: 0,
        },
      ],
      total: 1,
      limited: false,
    });
    await settle();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(search.matches, []);
    search.destroy();
    await settle();
  });
  it("coalesces pending searches and accumulates slices from the newest pattern", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    finish(source.requests[0], payload());
    await settle();
    const search = store.getSearchAdapter();
    for (const findPattern of ["old", "intermediate", "latest"]) {
      search.search({ findPattern, getFindPatternRegex: () => new RegExp(findPattern) });
    }
    assert.equal(source.requests.length, 2);
    finish(source.requests[1], { matches: [], total: 0, nextOffset: 5000 });
    await settle();
    assert.equal(source.requests.length, 3);
    assert.ok(source.requests[2].code.includes("latest"));
    assert.equal(source.requests[2].specification.priority, "background");
    finish(source.requests[2], { matches: [{ row: 1, column: 0 }], total: 1, nextOffset: 5000 });
    await settle();
    assert.ok(source.requests[3].code.includes('\\"offset\\":5000'));
    finish(source.requests[3], { matches: [{ row: 8000, column: 0 }], total: 1, nextOffset: null });
    await settle();
    assert.deepEqual(search.matches, [
      { row: 1, column: 0 },
      { row: 8000, column: 0 },
    ]);
    assert.equal(store.searchTotal, 2);
  });

  it("keeps session cleanup queued without the interactive query timeout", async () => {
    const source = kernel();
    store.load(source, "data");
    await settle();
    store.reset();
    const cleanup = source.requests.at(-1);
    assert.ok(cleanup.code.includes('\\"action\\":\\"close\\"'));
    assert.ok(cleanup.specification.timeoutMs === 0);
    assert.equal(cleanup.specification.priority, undefined);
    cleanup.finish({ status: "unavailable" });
    await settle();
    const retry = source.requests.at(-1);
    assert.notEqual(retry, cleanup);
    assert.equal(retry.code, cleanup.code);
    retry.finish();
    await settle();
    assert.equal(retry.disposed, true);
  });
  it("shows full-data profile controls and labels chart sampling", async () => {
    store.setPayload(payload());
    await settle();
    const component = new Explorer({
      store,
    });
    try {
      assert.ok(component.element.querySelector(".explorer-filter-form"));
      store.setViewMode("scatter");
      await settle();
      etch.updateSync(component);
      await settle();
      assert.ok(component.element.textContent.includes("(sample)"));
      store.viewMode = "summary";
      store.profile = {
        column: 0,
        label: "n",
        total: 10000,
        nulls: 0,
        distinct: 10000,
        histogram: [],
        top: [],
      };
      etch.updateSync(component);
      await settle();
      assert.ok(component.element.textContent.includes("exact profile of all 10000 matching rows"));
    } finally {
      component.destroy();
      await settle();
    }
  });
});
