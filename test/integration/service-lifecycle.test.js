const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { CompositeDisposable, Disposable, Emitter } = require("lumine");
const { recordRequest, generationKernel, settle } = require("../helpers/request-fixture");

describe("explorer provider ownership", () => {
  let main;
  let store;
  let leases;

  beforeEach(() => {
    main = require("../../lib/main");
    store = require("../../lib/explorer-store").explorerStore;
    main.initialize();
    main.activate();
    const hub = lumine.packages.serviceHub;
    leases = new CompositeDisposable(
      hub.consume("jupyter.kernel", "^1.0.0", main.consumeJupyterKernel),
      hub.consume("jupyter.context", "^1.0.0", main.consumeJupyterContext),
    );
  });

  afterEach(() => {
    leases.dispose();
    main.deactivate();
  });

  function publish(name, service) {
    const lease = lumine.packages.serviceHub.provide(name, "1.0.0", service);
    leases.add(lease);
    return lease;
  }

  function fakeKernel() {
    return generationKernel({
      language: "python",
      requests: [],
      request(specification) {
        return recordRequest(this, specification);
      },
    });
  }

  function provider(t, kernel = null) {
    return {
      getActiveKernel: () => kernel,
      getKernelForItem: () => kernel,
      getKernelForEditor: () => kernel,
      peekKernelState: () => ({ language: "python", connectionState: "ready" }),
      onDidRemoveKernel: t.mock.fn(() => new Disposable()),
    };
  }

  function context(expression) {
    return { getFocusedEditor: () => null, getExpressionAtCursor: () => expression };
  }

  function publishActivation(services) {
    const registrations = new CompositeDisposable();
    const publications = { registrations };
    leases.add(registrations);
    for (const [name, service] of Object.entries(services))
      lumine.packages.serviceHub.provideForActivation(name, { "1.0.0": service }, publications);
    return registrations;
  }

  it("cancels the previous provider's pinned query and ignores its old disposer", async (t) => {
    const kernel = fakeKernel();
    const first = publish("jupyter.kernel", provider(t, kernel));
    await settle();
    store.load(kernel, "value");
    const replacement = publish("jupyter.kernel", provider(t));
    await settle();
    assert.equal(kernel.requests[0].disposed, true);
    assert.equal(store.kernel, null);
    const pane = main.deserializeExplorerPane();
    first.dispose();
    assert.notEqual(pane.destroyed, true);
    replacement.dispose();
    assert.equal(pane.destroyed, true);
  });

  it("resets the store once per withdrawal and once per open pane at deactivation", async (t) => {
    const lease = publish("jupyter.kernel", provider(t));
    await settle();
    const first = main.deserializeExplorerPane();
    const reset = t.mock.method(store, "reset");
    lease.dispose();
    assert.equal(first.isDestroyed(), true);
    assert.equal(reset.mock.callCount(), 1);
    const second = main.deserializeExplorerPane();
    main.deactivate();
    assert.equal(second.isDestroyed(), true);
    assert.equal(reset.mock.callCount(), 2);
  });

  it("keeps a replacement pane's autocomplete service during synchronous reopening", (t) => {
    const item = main.deserializeExplorerPane();
    const previous = main.consumeAutocompleteWatchEditor(() => new Disposable());
    const service = t.mock.fn(() => new Disposable());
    let replacement;
    item.onDidDestroy(() => {
      replacement = main.deserializeExplorerPane();
      main.consumeAutocompleteWatchEditor(service);
    });
    main.deactivate();
    previous.dispose();
    assert.equal(main.deserializeExplorerPane(), replacement);
    const { autocompleteConsumer } = require("../../lib/autocomplete");
    const editor = {};
    try {
      autocompleteConsumer.watchPanelEditor(editor);
      assert.ok(
        ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
          service.mock.calls,
          [editor, ["default", "workspace-center"]],
        ),
      );
    } finally {
      autocompleteConsumer.forget(editor);
    }
  });

  it("releases a failing pane and its kernel binding before allowing a fresh open", async (t) => {
    const detach = t.mock.fn();
    publish("jupyter.kernel", { ...provider(t), onDidRemoveKernel: () => new Disposable(detach) });
    await settle();
    const item = main.deserializeExplorerPane();
    lumine.workspace.getCenter().getActivePane().addItem(item);
    const destroy = item.component.destroy.bind(item.component);
    t.mock.method(item.component, "destroy", () => {
      destroy();
      throw new Error("component cleanup failed");
    });
    assert.throws(
      () => main.deactivate(),
      (error) => error instanceof Error && error.message === "component cleanup failed",
    );
    assert.equal(lumine.workspace.paneForItem(item), undefined);
    assert.equal(item.emitter.disposed, true);
    assert.equal(detach.mock.callCount(), 1);
    assert.notEqual(main.deserializeExplorerPane(), item);
  });

  it("restores the previous kernel and context without closing the pane", async (t) => {
    const earlier = fakeKernel();
    const current = fakeKernel();
    const earlierProvider = provider(t, earlier);
    publish("jupyter.kernel", earlierProvider);
    publish("jupyter.context", context("previous"));
    await settle();
    const kernelLease = publish("jupyter.kernel", provider(t, current));
    const contextLease = publish("jupyter.context", context("current"));
    await settle();
    const open = () =>
      lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "jupyter-explorer:open");
    await open();
    assert.equal(store.kernel, current);
    assert.equal(store.expression, "current");
    const pane = main.deserializeExplorerPane();

    kernelLease.dispose();
    contextLease.dispose();

    assert.equal(current.requests[0].disposed, true);
    assert.equal(store.kernel, null);
    assert.equal(pane.destroyed, false);
    await open();
    assert.equal(main.deserializeExplorerPane(), pane);
    assert.equal(earlierProvider.onDidRemoveKernel.mock.callCount(), 2);
    assert.equal(store.kernel, earlier);
    assert.equal(store.expression, "previous");
  });

  it("uses the live cursor context during the retiring kernel's store reset", async (t) => {
    const earlier = fakeKernel();
    const retiring = fakeKernel();
    publish("jupyter.kernel", provider(t, earlier));
    publish("jupyter.context", context("live_expression"));
    const retiredExpression = t.mock.fn(() => "obsolete");
    const activation = publishActivation({
      "jupyter.kernel": provider(t, retiring),
      "jupyter.context": { ...context("obsolete"), getExpressionAtCursor: retiredExpression },
    });
    await settle();
    store.load(retiring, "old_query");
    let reopening;
    const listener = store.onDidUpdate(() => {
      if (store.kernel) return;
      listener.dispose();
      reopening = lumine.commands.dispatch(lumine.workspace.getElement(), "jupyter-explorer:open");
    });
    leases.add(listener);

    activation.dispose();
    await reopening;

    assert.equal(retiring.requests[0].disposed, true);
    assert.equal(retiredExpression.mock.callCount(), 0);
    assert.equal(store.kernel, earlier);
    assert.equal(store.expression, "live_expression");
  });

  it("does not read or receive kernel events after its publishing activation retires", async (t) => {
    const live = provider(t);
    publish("jupyter.kernel", live);
    const changed = new Emitter();
    const retiring = provider(t);
    const peek = t.mock.method(retiring, "peekKernelState");
    retiring.onDidChangeKernelState = (callback) => changed.on("change", callback);
    const target = lumine.workspace.getElement();
    const available = () => lumine.commands.canDispatch(target, "jupyter-explorer:open-data-file");
    const invalidate = t.mock.method(lumine.commands, "invalidateAvailability");
    const autocomplete = {};
    let availableDuringCleanup, invalidatedDuringCleanup;
    leases.add(
      changed,
      lumine.packages.serviceHub.consume("autocomplete.provider", "^1.0.0", (service) => {
        if (service !== autocomplete) return;
        return new Disposable(() => {
          availableDuringCleanup = available();
          const before = invalidate.mock.callCount();
          changed.emit("change");
          invalidatedDuringCleanup = invalidate.mock.callCount() !== before;
        });
      }),
    );
    // The REPL publishes autocomplete ahead of its kernel and context.
    const activation = publishActivation({
      "autocomplete.provider": autocomplete,
      "jupyter.kernel": retiring,
    });
    await settle();
    assert.equal(available(), true);
    peek.mock.resetCalls();

    activation.dispose();

    assert.equal(availableDuringCleanup, false);
    assert.equal(invalidatedDuringCleanup, false);
    assert.equal(peek.mock.callCount(), 0);
    assert.equal(available(), true);
  });

  it("keeps a shared provider bound until its last edge is withdrawn", async (t) => {
    const kernel = fakeKernel();
    const service = provider(t, kernel);
    const first = publish("jupyter.kernel", service);
    await settle();
    store.load(kernel, "value");
    const duplicate = publish("jupyter.kernel", service);
    await settle();

    duplicate.dispose();

    assert.equal(service.onDidRemoveKernel.mock.callCount(), 1);
    assert.equal(store.kernel, kernel);
    assert.notEqual(kernel.requests[0].disposed, true);
    first.dispose();
    assert.equal(kernel.requests[0].disposed, true);
  });

  it("does not submit a request if its transport changes during the loading update", async (t) => {
    const earlier = fakeKernel();
    const replacement = fakeKernel();
    publish("jupyter.kernel", provider(t, earlier));
    await settle();
    const listener = store.onDidUpdate(() => {
      if (!store.loading) return;
      listener.dispose();
      publish("jupyter.kernel", provider(t, replacement));
    });
    leases.add(listener);

    store.load(earlier, "value");

    assert.deepEqual(earlier.requests, []);
    assert.equal(store.kernel, null);
    assert.equal(store.session, null);
    assert.equal(store.loading, false);
  });

  it("attaches only the still-live provider when startup defers subscriptions", async (t) => {
    t.mock.method(lumine.packages, "hasLoadedInitialPackages", () => true);
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => false);
    const live = provider(t);
    const withdrawn = provider(t);
    publish("jupyter.kernel", live);
    publish("jupyter.kernel", withdrawn).dispose();
    assert.equal(live.onDidRemoveKernel.mock.callCount(), 0);

    await settle();

    assert.equal(live.onDidRemoveKernel.mock.callCount(), 1);
    assert.equal(withdrawn.onDidRemoveKernel.mock.callCount(), 0);
  });

  it("drops the command's file dialog result after the provider changes and returns", async (t) => {
    const earlier = fakeKernel();
    const original = provider(t, earlier);
    publish("jupyter.kernel", original);
    const target = lumine.workspace.getElement();
    globalThis.attachToDOM(target);
    const editor = await lumine.workspace.open();
    const dialog = Promise.withResolvers();
    try {
      const { window, documentItem } = lumine.workspace.resolveCommandContext(target);
      assert.equal(documentItem, editor);
      const showDialog = t.mock.method(
        window,
        "showOpenDialog",
        (
          (value) => () =>
            value
        )(dialog.promise),
      );
      await settle();
      const opening = lumine.commands.dispatch(target, "jupyter-explorer:open-data-file");
      assert.equal(showDialog.mock.callCount(), 1);
      if (!(showDialog.mock.callCount() > 0)) return;

      const replacement = provider(t);
      const lease = publish("jupyter.kernel", replacement);
      await settle();
      assert.equal(replacement.onDidRemoveKernel.mock.callCount(), 1);
      lease.dispose();
      await settle();
      assert.equal(original.onDidRemoveKernel.mock.callCount(), 2);
      dialog.resolve({ filePaths: ["data.parquet"] });

      await opening;

      assert.deepEqual(earlier.requests, []);
      assert.equal(store.kernel, null);
    } finally {
      dialog.resolve({ filePaths: [] });
      editor.destroy();
    }
  });

  it("drops a file dialog from a retired activation even if the same service returns", async (t) => {
    const kernel = fakeKernel();
    const service = provider(t, kernel);
    const autocomplete = {};
    const hub = lumine.packages.serviceHub;
    leases.add(
      hub.consume("autocomplete.provider", "^1.0.0", (value) => {
        if (value !== autocomplete) return;
        return new Disposable(() => publish("jupyter.kernel", service));
      }),
    );
    const activation = publishActivation({
      "autocomplete.provider": autocomplete,
      "jupyter.kernel": service,
    });
    const target = lumine.workspace.getElement();
    globalThis.attachToDOM(target);
    const editor = await lumine.workspace.open();
    const dialog = Promise.withResolvers();
    try {
      const { window } = lumine.workspace.resolveCommandContext(target);
      const showDialog = t.mock.method(
        window,
        "showOpenDialog",
        (
          (value) => () =>
            value
        )(dialog.promise),
      );
      await settle();
      const opening = lumine.commands.dispatch(target, "jupyter-explorer:open-data-file");
      assert.equal(showDialog.mock.callCount(), 1);

      activation.dispose();
      dialog.resolve({ filePaths: ["data.parquet"] });
      await opening;

      assert.equal(service.onDidRemoveKernel.mock.callCount(), 2);
      assert.deepEqual(kernel.requests, []);
      assert.equal(store.kernel, null);
    } finally {
      dialog.resolve({ filePaths: [] });
      editor.destroy();
    }
  });

  it("does not reopen a retired explorer provider", async () => {
    const service = main.provideExplorer();
    main.deactivate();
    assert.equal(await service.explore(null, "value"), undefined);
    assert.equal(
      lumine.workspace.getPaneItems().some((item) => item.getURI?.() === main.EXPLORER_URI),
      false,
    );
  });
  it("does not load a file after its dialog outlives the explorer package", async (t) => {
    let finish;
    t.mock.method(
      lumine.window,
      "showOpenDialog",
      (
        (value) => () =>
          value
      )(
        new Promise((resolve) => {
          finish = resolve;
        }),
      ),
    );
    const kernel = generationKernel({
      language: "python",
      requests: [],
      request(specification) {
        return recordRequest(this, specification);
      },
    });
    const opening = main.provideExplorer().openFile(kernel, null);
    main.deactivate();
    finish({ filePaths: ["data.parquet"] });
    assert.equal(await opening, undefined);
    assert.ok(kernel.requests.length === 0);
  });
});
