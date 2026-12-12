const { CompositeDisposable, Disposable, Emitter } = require("lumine");
const { recordRequest, generationKernel, settle } = require("./request-fixture");

describe("explorer provider ownership", () => {
  let main;
  let store;
  let leases;

  beforeEach(() => {
    main = require("../lib/main");
    store = require("../lib/explorer-store").explorerStore;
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

  function provider(kernel = null) {
    return {
      getActiveKernel: () => kernel,
      getKernelForItem: () => kernel,
      getKernelForEditor: () => kernel,
      peekKernelState: () => ({ language: "python", connectionState: "ready" }),
      onDidRemoveKernel: jasmine
        .createSpy("subscribe to removal")
        .and.callFake(() => new Disposable()),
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

  it("cancels the previous provider's pinned query and ignores its old disposer", async () => {
    const kernel = fakeKernel();
    const first = publish("jupyter.kernel", provider(kernel));
    await settle();
    store.load(kernel, "value");
    const replacement = publish("jupyter.kernel", provider());
    await settle();
    expect(kernel.requests[0].disposed).toBe(true);
    expect(store.kernel).toBeNull();
    const pane = main.deserializeExplorerPane();
    first.dispose();
    expect(pane.destroyed).not.toBe(true);
    replacement.dispose();
    expect(pane.destroyed).toBe(true);
  });

  it("resets the store once per withdrawal and once per open pane at deactivation", async () => {
    const lease = publish("jupyter.kernel", provider());
    await settle();
    const first = main.deserializeExplorerPane();
    const reset = spyOn(store, "reset").and.callThrough();
    lease.dispose();
    expect(first.isDestroyed()).toBeTrue();
    expect(reset).toHaveBeenCalledTimes(1);
    const second = main.deserializeExplorerPane();
    main.deactivate();
    expect(second.isDestroyed()).toBeTrue();
    expect(reset).toHaveBeenCalledTimes(2);
  });

  it("keeps a replacement pane's autocomplete service during synchronous reopening", () => {
    const item = main.deserializeExplorerPane();
    const previous = main.consumeAutocompleteWatchEditor(() => new Disposable());
    const service = jasmine.createSpy("new completions").and.callFake(() => new Disposable());
    let replacement;
    item.onDidDestroy(() => {
      replacement = main.deserializeExplorerPane();
      main.consumeAutocompleteWatchEditor(service);
    });
    main.deactivate();
    previous.dispose();
    expect(main.deserializeExplorerPane()).toBe(replacement);
    const { autocompleteConsumer } = require("../lib/autocomplete");
    const editor = {};
    try {
      autocompleteConsumer.watchPanelEditor(editor);
      expect(service).toHaveBeenCalledWith(editor, ["default", "workspace-center"]);
    } finally {
      autocompleteConsumer.forget(editor);
    }
  });

  it("releases a failing pane and its kernel binding before allowing a fresh open", async () => {
    const detach = jasmine.createSpy("detach kernel listener");
    publish("jupyter.kernel", { ...provider(), onDidRemoveKernel: () => new Disposable(detach) });
    await settle();
    const item = main.deserializeExplorerPane();
    lumine.workspace.getCenter().getActivePane().addItem(item);
    const destroy = item.component.destroy.bind(item.component);
    spyOn(item.component, "destroy").and.callFake(() => {
      destroy();
      throw new Error("component cleanup failed");
    });
    expect(() => main.deactivate()).toThrowError("component cleanup failed");
    expect(lumine.workspace.paneForItem(item)).toBeUndefined();
    expect(item.emitter.disposed).toBeTrue();
    expect(detach).toHaveBeenCalledTimes(1);
    expect(main.deserializeExplorerPane()).not.toBe(item);
  });

  it("restores the previous kernel and context without closing the pane", async () => {
    const earlier = fakeKernel();
    const current = fakeKernel();
    const earlierProvider = provider(earlier);
    publish("jupyter.kernel", earlierProvider);
    publish("jupyter.context", context("previous"));
    await settle();
    const kernelLease = publish("jupyter.kernel", provider(current));
    const contextLease = publish("jupyter.context", context("current"));
    await settle();
    const open = () =>
      lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "jupyter-explorer:open");
    await open();
    expect(store.kernel).toBe(current);
    expect(store.expression).toBe("current");
    const pane = main.deserializeExplorerPane();

    kernelLease.dispose();
    contextLease.dispose();

    expect(current.requests[0].disposed).toBe(true);
    expect(store.kernel).toBeNull();
    expect(pane.destroyed).toBe(false);
    await open();
    expect(main.deserializeExplorerPane()).toBe(pane);
    expect(earlierProvider.onDidRemoveKernel).toHaveBeenCalledTimes(2);
    expect(store.kernel).toBe(earlier);
    expect(store.expression).toBe("previous");
  });

  it("uses the live cursor context during the retiring kernel's store reset", async () => {
    const earlier = fakeKernel();
    const retiring = fakeKernel();
    publish("jupyter.kernel", provider(earlier));
    publish("jupyter.context", context("live_expression"));
    const retiredExpression = jasmine.createSpy("retired expression").and.returnValue("obsolete");
    const activation = publishActivation({
      "jupyter.kernel": provider(retiring),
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

    expect(retiring.requests[0].disposed).toBe(true);
    expect(retiredExpression).not.toHaveBeenCalled();
    expect(store.kernel).toBe(earlier);
    expect(store.expression).toBe("live_expression");
  });

  it("does not read or receive kernel events after its publishing activation retires", async () => {
    const live = provider();
    publish("jupyter.kernel", live);
    const changed = new Emitter();
    const retiring = provider();
    const peek = spyOn(retiring, "peekKernelState").and.callThrough();
    retiring.onDidChangeKernelState = (callback) => changed.on("change", callback);
    const target = lumine.workspace.getElement();
    const available = () => lumine.commands.canDispatch(target, "jupyter-explorer:open-data-file");
    const invalidate = spyOn(lumine.commands, "invalidateAvailability").and.callThrough();
    const autocomplete = {};
    let availableDuringCleanup, invalidatedDuringCleanup;
    leases.add(
      changed,
      lumine.packages.serviceHub.consume("autocomplete.provider", "^1.0.0", (service) => {
        if (service !== autocomplete) return;
        return new Disposable(() => {
          availableDuringCleanup = available();
          const before = invalidate.calls.count();
          changed.emit("change");
          invalidatedDuringCleanup = invalidate.calls.count() !== before;
        });
      }),
    );
    // The REPL publishes autocomplete ahead of its kernel and context.
    const activation = publishActivation({
      "autocomplete.provider": autocomplete,
      "jupyter.kernel": retiring,
    });
    await settle();
    expect(available()).toBe(true);
    peek.calls.reset();

    activation.dispose();

    expect(availableDuringCleanup).toBe(false);
    expect(invalidatedDuringCleanup).toBe(false);
    expect(peek).not.toHaveBeenCalled();
    expect(available()).toBe(true);
  });

  it("keeps a shared provider bound until its last edge is withdrawn", async () => {
    const kernel = fakeKernel();
    const service = provider(kernel);
    const first = publish("jupyter.kernel", service);
    await settle();
    store.load(kernel, "value");
    const duplicate = publish("jupyter.kernel", service);
    await settle();

    duplicate.dispose();

    expect(service.onDidRemoveKernel).toHaveBeenCalledTimes(1);
    expect(store.kernel).toBe(kernel);
    expect(kernel.requests[0].disposed).not.toBe(true);
    first.dispose();
    expect(kernel.requests[0].disposed).toBe(true);
  });

  it("does not submit a request if its transport changes during the loading update", async () => {
    const earlier = fakeKernel();
    const replacement = fakeKernel();
    publish("jupyter.kernel", provider(earlier));
    await settle();
    const listener = store.onDidUpdate(() => {
      if (!store.loading) return;
      listener.dispose();
      publish("jupyter.kernel", provider(replacement));
    });
    leases.add(listener);

    store.load(earlier, "value");

    expect(earlier.requests).toEqual([]);
    expect(store.kernel).toBeNull();
    expect(store.session).toBeNull();
    expect(store.loading).toBe(false);
  });

  it("attaches only the still-live provider when startup defers subscriptions", async () => {
    spyOn(lumine.packages, "hasLoadedInitialPackages").and.returnValue(true);
    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(false);
    const live = provider();
    const withdrawn = provider();
    publish("jupyter.kernel", live);
    publish("jupyter.kernel", withdrawn).dispose();
    expect(live.onDidRemoveKernel).not.toHaveBeenCalled();

    await settle();

    expect(live.onDidRemoveKernel).toHaveBeenCalledTimes(1);
    expect(withdrawn.onDidRemoveKernel).not.toHaveBeenCalled();
  });

  it("drops the command's file dialog result after the provider changes and returns", async () => {
    const earlier = fakeKernel();
    const original = provider(earlier);
    publish("jupyter.kernel", original);
    const target = lumine.workspace.getElement();
    jasmine.attachToDOM(target);
    const editor = await lumine.workspace.open();
    const dialog = Promise.withResolvers();
    try {
      const { window, documentItem } = lumine.workspace.resolveCommandContext(target);
      expect(documentItem).toBe(editor);
      const showDialog = spyOn(window, "showOpenDialog").and.returnValue(dialog.promise);
      await settle();
      const opening = lumine.commands.dispatch(target, "jupyter-explorer:open-data-file");
      expect(showDialog).toHaveBeenCalledTimes(1);
      if (!showDialog.calls.any()) return;

      const replacement = provider();
      const lease = publish("jupyter.kernel", replacement);
      await settle();
      expect(replacement.onDidRemoveKernel).toHaveBeenCalledTimes(1);
      lease.dispose();
      await settle();
      expect(original.onDidRemoveKernel).toHaveBeenCalledTimes(2);
      dialog.resolve({ filePaths: ["data.parquet"] });

      await opening;

      expect(earlier.requests).toEqual([]);
      expect(store.kernel).toBeNull();
    } finally {
      dialog.resolve({ filePaths: [] });
      editor.destroy();
    }
  });

  it("drops a file dialog from a retired activation even if the same service returns", async () => {
    const kernel = fakeKernel();
    const service = provider(kernel);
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
    jasmine.attachToDOM(target);
    const editor = await lumine.workspace.open();
    const dialog = Promise.withResolvers();
    try {
      const { window } = lumine.workspace.resolveCommandContext(target);
      const showDialog = spyOn(window, "showOpenDialog").and.returnValue(dialog.promise);
      await settle();
      const opening = lumine.commands.dispatch(target, "jupyter-explorer:open-data-file");
      expect(showDialog).toHaveBeenCalledTimes(1);

      activation.dispose();
      dialog.resolve({ filePaths: ["data.parquet"] });
      await opening;

      expect(service.onDidRemoveKernel).toHaveBeenCalledTimes(2);
      expect(kernel.requests).toEqual([]);
      expect(store.kernel).toBeNull();
    } finally {
      dialog.resolve({ filePaths: [] });
      editor.destroy();
    }
  });

  it("does not reopen a retired explorer provider", async () => {
    const service = main.provideExplorer();
    main.deactivate();
    expect(await service.explore(null, "value")).toBeUndefined();
    expect(
      lumine.workspace.getPaneItems().some((item) => item.getURI?.() === main.EXPLORER_URI),
    ).toBe(false);
  });
  it("does not load a file after its dialog outlives the explorer package", async () => {
    let finish;
    spyOn(lumine.window, "showOpenDialog").and.returnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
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
    expect(await opening).toBeUndefined();
    expect(kernel.requests.length).toBe(0);
  });
});
