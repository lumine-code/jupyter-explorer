const { Emitter, Disposable } = require("lumine");
const { AutocompleteWatchEditor } = require("../lib/autocomplete");

describe("explorer expression autocomplete service lifecycle", () => {
  let consumer, editor, emitter;
  beforeEach(() => {
    consumer = new AutocompleteWatchEditor();
    emitter = new Emitter();
    editor = { onDidDestroy: (callback) => emitter.on("destroy", callback) };
  });
  afterEach(() => {
    consumer.revoke();
    emitter.dispose();
  });

  it("connects editors created before the service arrives", () => {
    consumer.watchPanelEditor(editor);
    const service = jasmine.createSpy("watch editor").and.returnValue(new Disposable());
    consumer.consume(service);
    expect(service).toHaveBeenCalledWith(editor, ["default", "workspace-center"]);
  });

  it("moves existing editors to a replacement and ignores the old detach", () => {
    const oldWatch = new Disposable(jasmine.createSpy("old registration disposed"));
    const newWatch = new Disposable(jasmine.createSpy("new registration disposed"));
    spyOn(oldWatch, "dispose").and.callThrough();
    spyOn(newWatch, "dispose").and.callThrough();
    const original = consumer.consume(() => oldWatch);
    consumer.watchPanelEditor(editor);
    consumer.consume(() => newWatch);
    expect(oldWatch.dispose).toHaveBeenCalledTimes(1);
    original.dispose();
    expect(consumer.editors.get(editor)).toBe(newWatch);
    expect(newWatch.dispose).not.toHaveBeenCalled();
    emitter.emit("destroy");
    expect(newWatch.dispose).toHaveBeenCalledTimes(1);
    expect(consumer.editors.size).toBe(0);
  });

  it("reconnects existing editors to the previous live service through ServiceHub", () => {
    const hub = lumine.packages.serviceHub;
    const connection = hub.consume("autocomplete.watch-editor", "^1.0.0", (service) =>
      consumer.consume(service),
    );
    const earlier = jasmine.createSpy("earlier watch").and.callFake(() => new Disposable());
    const current = jasmine.createSpy("current watch").and.callFake(() => new Disposable());
    const first = hub.provide("autocomplete.watch-editor", "1.0.0", earlier);
    const second = hub.provide("autocomplete.watch-editor", "1.0.0", current);
    const duplicate = hub.provide("autocomplete.watch-editor", "1.0.0", current);
    try {
      consumer.watchPanelEditor(editor);
      const currentWatch = consumer.editors.get(editor);
      duplicate.dispose();
      expect(current).toHaveBeenCalledOnceWith(editor, ["default", "workspace-center"]);
      expect(consumer.editors.get(editor)).toBe(currentWatch);
      expect(currentWatch.disposed).toBe(false);

      second.dispose();

      expect(currentWatch.disposed).toBe(true);
      expect(earlier).toHaveBeenCalledOnceWith(editor, ["default", "workspace-center"]);
      const earlierWatch = consumer.editors.get(editor);
      first.dispose();
      expect(earlierWatch.disposed).toBe(true);
      expect(consumer.editors.get(editor)).toBeNull();
    } finally {
      connection.dispose();
      duplicate.dispose();
      second.dispose();
      first.dispose();
    }
  });
});
