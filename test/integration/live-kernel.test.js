const { describe, before, beforeEach, afterEach, after, it } = require("node:test");
const assert = require("node:assert/strict");
const { ExplorerStore } = require("../../lib/explorer-store");
const { executeQuery, fileExpression } = require("../../lib/kernel-query");
const { startLiveKernel } = require("../fixtures/live-kernel");

function waitForStore(store, ready) {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      subscription.dispose();
      reject(new Error("The live explorer did not finish its request"));
    }, 15000);
    const subscription = store.onDidUpdate(() => {
      if (!ready()) return;
      clearTimeout(timer);
      subscription.dispose();
      resolve();
    });
  });
}

describe(
  "explorer sessions in a real Python notebook kernel",
  {
    skip: process.env.LUMINE_TEST_LIVE_PYTHON !== "true" && "Requires LUMINE_TEST_LIVE_PYTHON=true",
  },
  () => {
    let kernel;
    let fixture;
    let store;

    before(
      async () => {
        fixture = await startLiveKernel(process.env.LUMINE_TEST_PYTHON || "python");
        kernel = fixture.kernel;
      },
      { timeout: 40000 },
    );

    beforeEach(() => {
      store = new ExplorerStore();
    });

    afterEach(
      async () => {
        store.reset();
        if (!kernel) return;
        const remaining = await executeQuery(
          kernel,
          "import json\nprint(json.dumps(len(globals().get('_jupyter_explorer_sessions', {}))))",
        );
        assert.ok(remaining === 0);
      },
      { timeout: 20000 },
    );

    after(
      async () => {
        await fixture?.close();
      },
      { timeout: 20000 },
    );

    async function load(expression) {
      store.load(kernel, expression);
      await waitForStore(store, () => !store.loading);
      assert.equal(store.error, null);
      assert.equal(store.payload?.paged, true);
    }

    it(
      "pages, filters and refreshes one persistent dataframe session without reevaluating it",
      { timeout: 60000 },
      async () => {
        const environment = await executeQuery(
          kernel,
          `import sys, json, numpy as np, pandas as pd, pyarrow as pa, ipykernel
calls = []
def notebook_data():
    calls.append(1)
    return pd.DataFrame({'n': np.arange(12000), 'tag': ['even', 'odd'] * 6000})
print(json.dumps({'python': '.'.join(map(str, sys.version_info[:3])), 'ipykernel': ipykernel.__version__}))`,
        );
        assert.equal(environment.python, "3.15.2");
        assert.equal(environment.ipykernel, "7.4.0");

        await load("notebook_data()");
        const originalSession = store.session.id;
        assert.equal(store.payload.row_count, 12000);
        assert.equal(store.payload.rows.length, 1000);
        const page = await store.fetchRows({ offset: 11500, limit: 2 });
        assert.deepEqual(page, [
          [11500, "even"],
          [11501, "odd"],
        ]);
        assert.equal(page[0]._explorer.navigation.accessor, ".iloc[11500]");

        store.addFilter({ column: 0, operator: "range", min: 10000, max: 10099 });
        await waitForStore(store, () => !store.loading);
        assert.equal(store.payload.row_count, 100);
        store.sortByColumn("n", 0, { direction: "descending" });
        await waitForStore(store, () => !store.loading);
        assert.deepEqual(await store.fetchRows({ offset: 0, limit: 2 }), [
          [10099, "odd"],
          [10098, "even"],
        ]);
        store.loadProfile();
        await waitForStore(store, () => !store.profileLoading);
        assert.equal(store.profileError, null);
        assert.equal(store.profile.total, 100);
        assert.equal(store.profile.distinct, 100);
        const search = await store.request("search", { source: "^10087$" });
        assert.deepEqual(search.matches, [{ row: 12, column: 0 }]);
        assert.deepEqual(
          await executeQuery(
            kernel,
            "print(json.dumps({'calls': len(calls), 'sessions': len(_jupyter_explorer_sessions)}))",
          ),
          { calls: 1, sessions: 1 },
        );

        store.refresh();
        await waitForStore(store, () => !store.loading);
        assert.equal(store.error, null);
        assert.equal(store.payload.row_count, 12000);
        assert.deepEqual(store.filters, []);
        assert.notEqual(store.session.id, originalSession);
        assert.deepEqual(
          await executeQuery(
            kernel,
            "print(json.dumps({'calls': len(calls), 'sessions': len(_jupyter_explorer_sessions)}))",
          ),
          { calls: 2, sessions: 1 },
        );
      },
    );

    it(
      "opens Arrow tables and all supported data files inside the running kernel",
      { timeout: 60000 },
      async () => {
        await executeQuery(
          kernel,
          `import json, numpy as np, pyarrow as pa, pyarrow.parquet as pq, pyarrow.feather as feather
table = pa.table({'n': np.arange(2500), 'tag': ['x'] * 2500})
pq.write_table(table, 'data.parquet')
feather.write_feather(table, 'data.feather')
with pa.OSFile('data.arrow', 'wb') as sink:
    with pa.ipc.new_file(sink, table.schema) as writer:
        writer.write_table(table)
with pa.OSFile('data.ipc', 'wb') as sink:
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
print(json.dumps(True))`,
        );
        for (const expression of [
          "table",
          ...["parquet", "feather", "arrow", "ipc"].map((extension) =>
            fileExpression(`data.${extension}`),
          ),
        ]) {
          await load(expression);
          assert.equal(store.payload.kind, "arrow");
          assert.equal(store.payload.row_count, 2500);
          const page = await store.fetchRows({ offset: 2400, limit: 1 });
          assert.deepEqual(page, [[2400, "x"]]);
          assert.equal(page[0]._explorer.navigation.accessor, ".slice(2400, 1)");
        }
        assert.equal(
          await executeQuery(kernel, "print(json.dumps(len(_jupyter_explorer_sessions)))"),
          1,
        );
      },
    );
  },
);
