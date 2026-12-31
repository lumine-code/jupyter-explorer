const InputBudget = require("./input-budget");
const etch = require("@lumine-code/etch");
const { dom } = etch;
const { AnimationFrame, CompositeDisposable } = require("lumine");
const { INDEX_COLUMN } = require("./explorer-store");
const { renderExplorerGrid } = require("./explorer-grid");
const { autocompleteConsumer: AutocompleteConsumer } = require("./autocomplete");
const plotlyLoader = require("./plotly-loader");

// View modes, inspired by the nteract explorer's view toolbar. "grid" and
// "summary" are tabular; the rest are Plotly charts.
const VIEWS = [
  { id: "grid", label: "Grid", icon: "icon-list-unordered" },
  { id: "line", label: "Line", icon: "icon-graph" },
  { id: "scatter", label: "Scatter", icon: "icon-primitive-dot" },
  { id: "heatmap", label: "Heatmap", icon: "icon-server" },
];

// Per-view control spec. `x`/`y`/`z` are single-select axes (z optional -> 3D),
// `color` is a categorical group-by, `metrics` is a multi-select used only by
// parallel coordinates. Labels override the default control titles.
const VIEW_SPEC = {
  scatter: { x: true, y: true, z: true, color: true },
  line: { x: true, y: true, z: true, color: true },
  bar: { x: true, y: true, color: true },
  area: { x: true, y: true, color: true },
  histogram: { y: true, color: true, yLabel: "Value" },
  box: { x: true, xOptional: true, xLabel: "Group", y: true, yLabel: "Value", color: true },
  heatmap: { x: true, y: true },
  parallel: { metrics: true },
};

/**
 * In-flow message used inside the body (below the controls). Unlike
 * `background-tips`/`.centered`, this does not absolutely position itself, so it
 * never overlaps the header controls.
 */
function renderMessage(children) {
  return dom("div", { className: "explorer-message" }, children);
}

function clearExpressionOrAbortMultiCursor(editor, onChange, event) {
  if ((editor.getCursors?.().length || 0) > 1 || (editor.getSelections?.().length || 0) > 1) {
    event?.abortKeyBinding?.();
    return;
  }
  editor.setText("");
  onChange("");
}

function formatCell(value) {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    return String(value);
  }
  return String(value);
}

// Small footer note shown when the kernel capped the number of fetched rows.
function renderGridFooter({ store }) {
  const payload = store.payload;
  if (payload?.paged) {
    return dom(
      "div",
      { className: "explorer-pager text-subtle" },
      dom(
        "span",
        null,
        payload.row_count,
        " matching rows of ",
        payload.total_rows,
        "; rows load as you scroll.",
      ),
      store.searchLimited
        ? dom(
            "span",
            null,
            "Search found ",
            store.searchTotal,
            " matches; navigation shows the first 10,000.",
          )
        : null,
    );
  }
  if (!payload || !payload.truncated) {
    return null;
  }
  return dom(
    "div",
    { className: "explorer-pager" },
    dom(
      "span",
      { className: "output-truncated" },
      "showing first ",
      payload.rows.length,
      " of ",
      payload.total_rows,
      " rows",
    ),
  );
}

function toNum(v) {
  if (v == null || (typeof v === "string" && v.trim() === "")) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// Coerce an axis range bound to a number (date strings -> ms) so a range can be
// scaled around its center.
function toMs(v) {
  if (typeof v === "number") {
    return v;
  }
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? Number(v) : t;
}

function colValues(payload, col) {
  if (col === INDEX_COLUMN) {
    return payload.index || [];
  }
  const i = payload.columns.indexOf(col);
  return payload.rows.map((row) => row[i]);
}

// Values for a numeric value-axis: coerce so numeric-as-text columns (common in
// object-dtype DataFrame columns) still plot; non-numeric cells become gaps.
function numValues(payload, col) {
  return colValues(payload, col).map(toNum);
}

// True when the array has finite numbers spanning a non-zero range, i.e. it can
// be binned. histogram2d produces NaN image dimensions otherwise.
function hasNumericRange(arr) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of arr) {
    if (v !== null && Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return max > min;
}

function pick(arr, indices) {
  return indices.map((i) => arr[i]);
}

// Original row index for each row, attached to traces as customdata so a clicked
// point can be mapped back to its grid row.
function rowIndices(payload) {
  return payload.rows.map((_, i) => i);
}

// Group row indices by the (stringified) value of a categorical column.
function groupByColor(payload, colorCol) {
  const vals = colValues(payload, colorCol);
  const groups = new Map();
  vals.forEach((v, i) => {
    const key = v === null || v === undefined ? "(null)" : String(v);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(i);
  });
  return [...groups.entries()].map(([key, indices]) => ({ key, indices }));
}

const BASE_LAYOUT = {
  autosize: true,
  margin: { l: 50, r: 20, t: 30, b: 40 },
  showlegend: false,
  paper_bgcolor: "rgba(0,0,0,0)",
  plot_bgcolor: "rgba(0,0,0,0)",
  xaxis: {},
  yaxis: {},
};

function resolvedThemeColor(element, variable, fallback) {
  const probe = element.ownerDocument.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(${variable}, ${fallback})`;
  element.appendChild(probe);
  const color = element.ownerDocument.defaultView.getComputedStyle(probe).color || fallback;
  probe.remove();
  return color;
}

function plotTheme(element) {
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  return {
    text: resolvedThemeColor(element, "--text-color", style.color || "rgb(157, 165, 180)"),
    grid: resolvedThemeColor(element, "--base-border-color", "rgb(96, 96, 96)"),
    fontFamily: style.fontFamily || undefined,
    fontSize: Number.parseFloat(style.fontSize) || undefined,
  };
}

function themedAxis(axis, theme) {
  return {
    color: theme.text,
    gridcolor: theme.grid,
    zerolinecolor: theme.grid,
    ...axis,
  };
}

function themedPlotLayout(layout, theme, threeDimensional = false) {
  const themed = {
    ...layout,
    font: {
      color: theme.text,
      ...(theme.fontFamily ? { family: theme.fontFamily } : null),
      ...(theme.fontSize ? { size: theme.fontSize } : null),
      ...layout.font,
    },
    legend: {
      bgcolor: "rgba(0,0,0,0)",
      ...layout.legend,
    },
    xaxis: themedAxis(layout.xaxis || {}, theme),
    yaxis: themedAxis(layout.yaxis || {}, theme),
  };
  if (threeDimensional || layout.scene) {
    const scene = layout.scene || {};
    themed.scene = {
      bgcolor: "rgba(0,0,0,0)",
      ...scene,
      xaxis: themedAxis(scene.xaxis || {}, theme),
      yaxis: themedAxis(scene.yaxis || {}, theme),
      zaxis: themedAxis(scene.zaxis || {}, theme),
    };
  }
  return themed;
}

// Is this a 3D plot? Only scatter / line with a Z axis selected.
function is3D(view, zColumn) {
  return (view === "scatter" || view === "line") && Boolean(zColumn);
}

function axisTitle(col) {
  return col === INDEX_COLUMN ? "index" : col;
}

function buildFigure(payload, view, axes) {
  const { x, y, z, color, metrics } = axes;

  if (view === "heatmap") {
    // 2D density of the two selected columns. Bail out on degenerate data
    // (no finite values or zero range) which would make Plotly compute NaN bins.
    const xs = numValues(payload, x);
    const ys = numValues(payload, y);
    if (!hasNumericRange(xs) || !hasNumericRange(ys)) {
      return null;
    }
    return {
      data: [{ type: "histogram2d", x: xs, y: ys, colorscale: "YlOrRd" }],
      layout: {
        ...BASE_LAYOUT,
        showlegend: false,
        xaxis: { title: axisTitle(x) },
        yaxis: { title: axisTitle(y) },
      },
    };
  }

  if (view === "parallel") {
    const dimensions = metrics.map((c) => ({
      label: c,
      values: colValues(payload, c).map(toNum),
    }));
    return {
      data: [{ type: "parcoords", dimensions }],
      layout: { ...BASE_LAYOUT, showlegend: false },
    };
  }

  if (view === "histogram") {
    const data = [];
    const yv = numValues(payload, y);
    if (color) {
      for (const g of groupByColor(payload, color)) {
        data.push({ type: "histogram", x: pick(yv, g.indices), name: g.key, opacity: 0.7 });
      }
    } else {
      data.push({ type: "histogram", x: yv });
    }
    return {
      data,
      layout: { ...BASE_LAYOUT, barmode: "overlay", xaxis: { title: axisTitle(y) } },
    };
  }

  if (view === "box") {
    const yv = numValues(payload, y);
    const groupX = x && x !== INDEX_COLUMN ? colValues(payload, x).map(String) : null;
    const data = [];
    if (color) {
      for (const g of groupByColor(payload, color)) {
        data.push({
          type: "box",
          y: pick(yv, g.indices),
          x: groupX ? pick(groupX, g.indices) : undefined,
          name: g.key,
        });
      }
    } else {
      data.push({ type: "box", y: yv, x: groupX || undefined, name: axisTitle(y) });
    }
    return { data, layout: { ...BASE_LAYOUT, boxmode: "group" } };
  }

  // scatter / line / bar / area. Y is always a numeric value axis; X stays raw
  // in 2D so categorical / datetime axes work, but is numeric in 3D space.
  const yVals = numValues(payload, y);

  if (is3D(view, z)) {
    const xVals = numValues(payload, x);
    const zVals = numValues(payload, z);
    const base = {
      type: "scatter3d",
      mode: view === "line" ? "lines" : "markers",
      marker: { size: 3 },
    };
    const data = [];
    if (color) {
      for (const g of groupByColor(payload, color)) {
        data.push({
          ...base,
          x: pick(xVals, g.indices),
          y: pick(yVals, g.indices),
          z: pick(zVals, g.indices),
          customdata: g.indices,
          name: g.key,
        });
      }
    } else {
      data.push({ ...base, x: xVals, y: yVals, z: zVals, customdata: rowIndices(payload) });
    }
    return {
      data,
      layout: {
        ...BASE_LAYOUT,
        scene: {
          dragmode: "turntable",
          xaxis: { title: axisTitle(x) },
          yaxis: { title: axisTitle(y) },
          zaxis: { title: axisTitle(z) },
        },
      },
    };
  }

  const xVals = colValues(payload, x);
  const base = {
    line: { type: "scatter", mode: "lines" },
    scatter: { type: "scatter", mode: "markers" },
    bar: { type: "bar" },
    area: { type: "scatter", mode: "lines", stackgroup: "one" },
  }[view];

  const data = [];
  if (color) {
    for (const g of groupByColor(payload, color)) {
      data.push({
        ...base,
        x: pick(xVals, g.indices),
        y: pick(yVals, g.indices),
        customdata: g.indices,
        name: g.key,
      });
    }
  } else {
    data.push({ ...base, x: xVals, y: yVals, customdata: rowIndices(payload), name: axisTitle(y) });
  }

  const extra = view === "bar" ? { barmode: "group" } : {};
  return {
    data,
    layout: {
      ...BASE_LAYOUT,
      ...extra,
      xaxis: { title: axisTitle(x) },
      yaxis: { title: axisTitle(y) },
    },
  };
}

/**
 * Plotly chart that fills its container and resizes with it. Unlike the shared
 * PlotlyTransform (used by inline outputs with a fixed min-height), this is meant
 * to occupy the full Data Explorer panel, so it sets width/height 100% and uses a
 * ResizeObserver to keep the plot sized to the pane.
 */
class ResponsivePlot {
  // Plotly throws on some degenerate figures. React had an error boundary above
  // this component; without one, the failure is caught where it happens and
  // reported in place of the chart.
  error = null;

  constructor(props) {
    this.props = props;
    this.destroyed = false;
    this.drawToken = 0;
    this.drawChain = Promise.resolve();
    this.panFrame = new AnimationFrame();
    etch.initialize(this);
    this.document = this.element.ownerDocument;
    this.domWindow = this.document.defaultView;
    this.didMount();
  }

  // Plotly uses the right mouse button to orbit 3D plots, so the browser context
  // menu must be suppressed. A native capture-phase listener is used because
  // Plotly's inner DOM (incl. the WebGL canvas) doesn't reliably reach React's
  // delegated onContextMenu handler.
  preventContextMenu = (e) => {
    e.preventDefault();
    // Stop propagation so the editor's document-level context-menu manager doesn't show
    // its menu either (preventDefault only blocks the native browser menu).
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  // Stretch (+, factor < 1) or compress (−, factor > 1) one axis by scaling its
  // range around its center.
  stretchAxis = (axisKey, factor) => {
    const gd = this.refs.container;
    if (!gd || !gd._fullLayout || !this.Plotly) {
      return;
    }
    const layout = this.props.is3D ? gd._fullLayout.scene : gd._fullLayout;
    const axis = layout && layout[axisKey];
    if (!axis || !axis.range) {
      return;
    }
    const a = toMs(axis.range[0]);
    const b = toMs(axis.range[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      return;
    }
    const center = (a + b) / 2;
    const half = ((b - a) / 2) * factor;
    const path = this.props.is3D ? `scene.${axisKey}.range` : `${axisKey}.range`;
    this.plotAction(() => this.Plotly.relayout(gd, { [path]: [center - half, center + half] }));
  };

  downloadImage = async (gd) => {
    try {
      const dataUrl = await this.Plotly.toImage(gd);
      if (!this.destroyed) return lumine.window.downloadURL(dataUrl);
    } catch (error) {
      if (!this.destroyed) {
        lumine.notifications.addError("Failed to download plot", { detail: error.message });
      }
    }
  };

  plotAction(action) {
    if (this.destroyed) return Promise.resolve();
    const token = this.drawToken;
    return Promise.resolve()
      .then(() => (this.destroyed || token !== this.drawToken ? undefined : action()))
      .catch((error) => {
        if (this.destroyed || token !== this.drawToken) return;
        this.error = error;
        return etch.update(this);
      });
  }

  // Draw only once the container has a real size. Plotly throws (e.g.
  // createImageData with zero width) if it renders into a 0-sized element, which
  // happens when the pane/plot is laid out but not yet visible.
  tryDraw() {
    const gd = this.refs.container;
    if (this.destroyed || !gd || gd.clientWidth === 0 || gd.clientHeight === 0) {
      return;
    }
    return this.draw(this._drawn ? "react" : "newPlot");
  }

  draw(method, theme = plotTheme(this.refs.container)) {
    const gd = this.refs.container;
    const figure = this.props.figure;
    const threeDimensional = this.props.is3D;
    const token = ++this.drawToken;
    const job = this.drawChain.then(async () => {
      if (this.destroyed || token !== this.drawToken) return;
      try {
        if (!this.Plotly) {
          const runtime = await plotlyLoader.loadPlotly();
          if (this.destroyed || token !== this.drawToken) return;
          this.Plotly = runtime;
        }
        const hadPlot = this._drawn;
        // A newer draw may have requested react while initialization was
        // still pending. Decide only once that earlier work has settled.
        method = hadPlot ? "react" : "newPlot";
        await this.Plotly[method](
          gd,
          figure.data,
          themedPlotLayout(figure.layout, theme, threeDimensional),
          {
            responsive: true,
            displaylogo: false,
            scrollZoom: true,
            modeBarButtonsToRemove: ["toImage"],
            modeBarButtonsToAdd: [
              {
                name: "Download plot as a png",
                icon: this.Plotly.Icons.camera,
                click: this.downloadImage,
              },
            ],
          },
        );
        this._drawn = true;
        this.themeSignature = JSON.stringify(theme);
        if (!this.destroyed && !hadPlot) gd.on?.("plotly_click", this.handlePlotClick);
      } catch (error) {
        this._drawn = false;
        if (!this.destroyed && token === this.drawToken) {
          this.error = error;
          await etch.update(this);
        }
      } finally {
        if (this.destroyed) this.Plotly?.purge(gd);
      }
    });
    this.drawChain = job;
    return job;
  }

  applyTheme() {
    if (this.destroyed || !this._drawn || !this.refs.container || !this.Plotly) return;
    const theme = plotTheme(this.refs.container);
    const signature = JSON.stringify(theme);
    if (signature === this.themeSignature) return;
    // Plotly redraws its SVG and WebGL layers during `react`. Called from the
    // theme notification's microtask, this lands before the View Transition
    // captures its new state.
    this.draw("react", theme);
  }

  // Right-drag pans 2D plots (matching the right-button move on 3D, which Plotly
  // handles natively). Converts pixel movement to axis-range shifts.
  handleMouseDown = (e) => {
    if (e.button === 0) {
      // Plotly handles presses on non-focusable SVG/canvas descendants, so the
      // browser does not focus the surrounding pane on its own. Focus the
      // plot surface without consuming the press: PaneElement then activates
      // this pane, while Plotly still receives the same gesture.
      this.refs.container.closest(".explorer-plot")?.focus({ preventScroll: true });
      return;
    }
    if (e.button !== 2 || this.props.is3D) {
      return;
    }
    const fl = this.refs.container && this.refs.container._fullLayout;
    if (!fl || !fl.xaxis || !fl.yaxis || !fl.xaxis.range || !fl.yaxis.range) {
      return;
    }
    this.cancelPan();
    if (!(fl.xaxis._length > 0) || !(fl.yaxis._length > 0)) return;
    this._pan = {
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      sentX: e.clientX,
      sentY: e.clientY,
      xRange: fl.xaxis.range.map(toMs),
      yRange: fl.yaxis.range.map(toMs),
      xLen: fl.xaxis._length,
      yLen: fl.yaxis._length,
    };
    // Stop Plotly's own drag layer from seeing this (otherwise it box-zooms on
    // release). Capture phase + stopPropagation keeps it from starting a drag.
    e.preventDefault();
    e.stopPropagation();
    this.domWindow.addEventListener("mousemove", this.handleMouseMove);
    this.domWindow.addEventListener("mouseup", this.handleMouseUp, true);
    this.domWindow.addEventListener("blur", this.cancelPan);
    this.domWindow.addEventListener("pointercancel", this.cancelPan, true);
  };

  handleMouseMove = (e) => {
    if (!this._pan) return;
    if (!(e.buttons & 2)) return this.cancelPan();
    this._pan.x = e.clientX;
    this._pan.y = e.clientY;
    if (!this.panOperation) this.panFrame.schedule(this.domWindow, this.flushPan);
  };

  handleMouseUp = (e) => {
    if (!this._pan || e.button !== 2) return;
    this.stopTrackingPan();
    this._pan.x = e.clientX;
    this._pan.y = e.clientY;
    this._pan.released = true;
    this.flushPan();
  };

  // Plotly can take longer than a frame. Keep one relayout in flight and
  // the latest absolute pointer position, including the release itself.
  flushPan = () => {
    const p = this._pan;
    const gd = this.refs.container;
    if (!p || this.panOperation || !gd || !this.Plotly) return;
    if (p.x === p.sentX && p.y === p.sentY) {
      if (p.released) this._pan = null;
      return;
    }
    p.sentX = p.x;
    p.sentY = p.y;
    const dx = ((p.x - p.startX) / p.xLen) * (p.xRange[1] - p.xRange[0]);
    const dy = ((p.y - p.startY) / p.yLen) * (p.yRange[1] - p.yRange[0]);
    this.panOperation = this.plotAction(() => {
      if (this._pan !== p) return;
      return this.Plotly.relayout(gd, {
        "xaxis.range": [p.xRange[0] - dx, p.xRange[1] - dx],
        "yaxis.range": [p.yRange[0] + dy, p.yRange[1] + dy],
      });
    }).finally(() => {
      this.panOperation = null;
      const current = this._pan;
      if (!current) return;
      if (current.released) this.flushPan();
      else if (current.x !== current.sentX || current.y !== current.sentY)
        this.panFrame.schedule(this.domWindow, this.flushPan);
    });
  };

  cancelPan = () => {
    if (!this._pan) return;
    this.stopTrackingPan();
    this._pan = null;
  };

  stopTrackingPan() {
    this.panFrame.cancel();
    this.domWindow.removeEventListener("mousemove", this.handleMouseMove);
    this.domWindow.removeEventListener("mouseup", this.handleMouseUp, true);
    this.domWindow.removeEventListener("blur", this.cancelPan);
    this.domWindow.removeEventListener("pointercancel", this.cancelPan, true);
  }

  // Escape clears any active box/lasso selection (un-dims all points).
  handleKeyDown = (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.repeat || e.isComposing) {
      return;
    }
    const gd = this.refs.container;
    if (gd && this.Plotly) {
      this.plotAction(() => this.Plotly.restyle(gd, { selectedpoints: [null] }));
    }
  };

  // A clicked point carries its original row index in customdata; report it so
  // the grid can jump to that row.
  handlePlotClick = (event) => {
    const point = event && event.points && event.points[0];
    if (!point || point.customdata == null) {
      return;
    }
    if (this.props.onPointClick) {
      this.props.onPointClick(point.customdata);
    }
  };

  didMount() {
    this.subscriptions = new CompositeDisposable(
      lumine.themes.onDidChangeVariables(() => this.applyTheme()),
    );
    this.refs.container.addEventListener("contextmenu", this.preventContextMenu, true);
    this.refs.container.addEventListener("mousedown", this.handleMouseDown, true);
    this.bindPresentationDocument(this.element.ownerDocument);
    this.subscriptions.add(
      lumine.views.addWindowParticipant(this.element, {
        prepareWindowChange: async () => {
          this.cancelPan();
          await Promise.all([this.drawChain, this.panOperation]);
        },
        didAttachToWindow: ({ document }) => this.bindPresentationDocument(document),
      }),
    );
    this.tryDraw();
  }

  bindPresentationDocument(document) {
    if (this.presentationDocument === document) return;
    if (this.presentationDocument) {
      this.cancelPan();
      this.resizeObserver?.disconnect();
    }
    this.presentationDocument = document;
    this.document = document;
    this.domWindow = document.defaultView;
    this.resizeObserver = new this.domWindow.ResizeObserver(() => {
      const gd = this.refs.container;
      if (!gd) return;
      if (!gd.clientWidth || !gd.clientHeight) this.cancelPan();
      else if (!this._drawn) this.tryDraw();
      else this.plotAction(() => this.Plotly.Plots.resize(gd));
    });
    this.resizeObserver.observe(this.refs.container);
  }

  update(props) {
    const previous = this.props;
    this.props = props;
    if (previous.figure !== props.figure) {
      this.cancelPan();
      this.drawToken++;
      this.error = null;
      return etch.update(this).then(() => this.tryDraw());
    }
    return etch.update(this);
  }

  destroy() {
    if (this.destroyed) return Promise.resolve();
    this.destroyed = true;
    this.drawToken++;
    this.teardown();
    return etch.destroySync(this);
  }

  teardown() {
    this.subscriptions?.dispose();
    this.subscriptions = null;
    this.cancelPan();
    this.panFrame.dispose();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
    if (this.refs.container) {
      this.refs.container.removeEventListener("contextmenu", this.preventContextMenu, true);
      this.refs.container.removeEventListener("mousedown", this.handleMouseDown, true);
    }
    if (this.Plotly && this.refs.container) {
      this.Plotly.purge(this.refs.container);
    }
  }

  render() {
    return dom(
      "div",
      { className: "explorer-plotly-host", style: { width: "100%", height: "100%" } },
      this.error
        ? renderMessage("Could not render this plot. Try different axes or another view.")
        : null,
      dom("div", {
        ref: "container",
        key: "chart",
        className: "explorer-plotly",
        style: { display: this.error ? "none" : "" },
      }),
    );
  }
}

class ExplorerSelectBox {
  constructor(props) {
    this.props = props;
    this.controller = lumine.menu.createSelectBox({
      items: props.items,
      value: props.value,
      ariaLabel: props.ariaLabel,
      className: props.className,
    });
    this.element = this.controller.element;
    this.changeDisposable = this.controller.onDidChange(({ value }) => this.props.onChange(value));
  }

  update(props) {
    this.props = props;
    this.controller.setItems(props.items, { value: props.value });
  }

  destroy() {
    this.changeDisposable.dispose();
    this.controller.destroy();
  }
}

// Single-select axis dropdown. `optional` adds a "(none)" entry. When `axisKey`
// + `onStretch` are given, the label also carries −/+ buttons that stretch /
// compress that plot axis.
function renderAxisSelect({ label, value, options, optional, onChange, axisKey, onStretch }) {
  return dom(
    "div",
    { className: "explorer-control" },
    dom("span", { className: "explorer-control-label" }, label),
    dom(
      "div",
      { className: "explorer-axis-group" },
      onStretch
        ? dom(
            etch.Fragment,
            null,
            dom(
              "button",
              {
                type: "button",
                className: "btn native-key-bindings",
                title: `Compress ${label} axis`,
                attributes: { "aria-label": `Compress ${label} axis` },
                onClick: () => onStretch(axisKey, 1.25),
              },
              "−",
            ),
            dom(
              "button",
              {
                type: "button",
                className: "btn native-key-bindings",
                title: `Stretch ${label} axis`,
                attributes: { "aria-label": `Stretch ${label} axis` },
                onClick: () => onStretch(axisKey, 0.8),
              },
              "+",
            ),
          )
        : null,
      dom(ExplorerSelectBox, {
        key: `${label}-select`,
        className: "explorer-axis-select",
        ariaLabel: `${label} axis`,
        items: optional ? [{ value: "", label: "(none)" }, ...options] : options,
        value: value || "",
        onChange: onChange,
      }),
    ),
  );
}

function renderChartControls({ store, view, onStretch }) {
  const payload = store.payload;
  const spec = VIEW_SPEC[view] || {};
  const numeric = payload.numeric_columns || [];
  const categorical = payload.columns.filter((c) => !numeric.includes(c));

  const columnOptions = payload.columns.map((c) => ({ value: c, label: c }));
  const allOptions = [{ value: INDEX_COLUMN, label: "(index)" }, ...columnOptions];
  const categoricalOptions = categorical.map((c) => ({ value: c, label: c }));

  return dom(
    "div",
    { className: "explorer-plot-controls" },
    spec.x
      ? renderAxisSelect({
          label: spec.xLabel || "X",
          value: store.xColumn,
          options: allOptions,
          optional: spec.xOptional,
          onChange: store.setXColumn,
          axisKey: "xaxis",
          onStretch: onStretch,
        })
      : null,
    spec.y
      ? renderAxisSelect({
          label: spec.yLabel || "Y",
          value: store.yColumn,
          options: columnOptions,
          onChange: store.setYColumn,
          axisKey: "yaxis",
          onStretch: onStretch,
        })
      : null,
    spec.z
      ? renderAxisSelect({
          label: "Z",
          value: store.zColumn,
          options: columnOptions,
          optional: true,
          onChange: store.setZColumn,
          axisKey: "zaxis",
          onStretch: onStretch,
        })
      : null,
    spec.color && categorical.length > 0
      ? renderAxisSelect({
          label: "Color",
          value: store.colorColumn,
          options: categoricalOptions,
          optional: true,
          onChange: store.setColorColumn,
        })
      : null,
    spec.metrics
      ? dom(
          "div",
          { className: "explorer-control explorer-ycols" },
          dom("span", null, "Dimensions"),
          dom(
            "div",
            { className: "explorer-ycol-list" },
            numeric.map((col) =>
              dom(
                "label",
                { key: col, className: "input-label" },
                dom("input", {
                  className: "input-checkbox",
                  type: "checkbox",
                  checked: store.yColumns.includes(col),
                  onChange: () => store.toggleYColumn(col),
                }),
                dom("span", null, col),
              ),
            ),
          ),
        )
      : null,
  );
}

// The plot body only; axis controls live in the header (ChartControls).
const plotFigures = new WeakMap();

function figureForStore(store, view, axes) {
  const previous = plotFigures.get(store);
  if (
    previous &&
    previous.payload === store.payload &&
    previous.view === view &&
    Object.keys(axes).every((key) => axes[key] === previous.axes[key])
  )
    return previous.figure;
  const figure = buildFigure(store.payload, view, axes);
  plotFigures.set(store, { payload: store.payload, view, axes, figure });
  return figure;
}

function renderChartPlot({ store, view, plotRef, onPointClick, onKeyDown }) {
  const payload = store.payload;
  if (!payload || !Array.isArray(payload.columns) || payload.columns.length === 0) {
    return renderMessage("No columns available to plot");
  }

  const spec = VIEW_SPEC[view] || {};
  const numeric = payload.numeric_columns || [];
  // Parallel coordinates can only use the auto-detected numeric columns.
  if (view === "parallel" && numeric.length === 0) {
    return renderMessage("No numeric columns available for this view");
  }

  const axes = {
    x: store.xColumn,
    y: store.yColumn,
    z: store.zColumn,
    color: store.colorColumn,
    metrics: store.yColumns,
  };

  // Readiness: views that need a Y axis require it; parallel needs >=1 metric.
  const ready = spec.metrics ? store.yColumns.length > 0 : !spec.y || Boolean(store.yColumn);
  const figure = ready ? figureForStore(store, view, axes) : null;

  // Remount Plotly when the chart type or its dimensionality changes so 2D<->3D
  // switches do a clean newPlot instead of a redraw with stale axes.
  const threeD = is3D(view, store.zColumn);
  const plotKey = `${view}-${threeD ? "3d" : "2d"}`;

  return dom(
    "div",
    { className: "explorer-plot", tabIndex: 0, onKeyDown: onKeyDown },
    dom(
      "div",
      { className: "explorer-plot-area" },
      figure
        ? dom(ResponsivePlot, {
            ref: plotRef,
            key: plotKey,
            figure: figure,
            is3D: threeD,
            onPointClick: onPointClick,
          })
        : ready
          ? renderMessage("Not enough numeric data to plot the selected axes")
          : renderMessage("Select the axes to plot"),
    ),
  );
}

function renderSummaryView({ store }) {
  if (store.payload?.paged) return renderColumnProfile(store);
  const summary = store.payload && store.payload.summary;
  if (!summary || !Array.isArray(summary.rows)) {
    return renderMessage("No summary statistics available for this data");
  }
  return dom(
    "div",
    {
      className: "explorer-table-wrapper native-key-bindings",
      tabIndex: 0,
      attributes: { "data-scrollbar": "auto", "data-scroll-wheel": "" },
    },
    dom(
      "table",
      { className: "explorer-table" },
      dom(
        "thead",
        null,
        dom(
          "tr",
          null,
          dom("th", { className: "explorer-index-head" }),
          summary.stats.map((s, i) => dom("th", { key: i }, s)),
        ),
      ),
      dom(
        "tbody",
        null,
        summary.rows.map((row, r) =>
          dom(
            "tr",
            { key: r },
            dom("td", { className: "explorer-index-cell" }, summary.index[r]),
            row.map((cell, c) => dom("td", { key: c }, formatCell(cell))),
          ),
        ),
      ),
    ),
  );
}

function renderColumnProfile(store) {
  if (store.profileError)
    return renderMessage(dom("span", { className: "text-error" }, store.profileError));
  const profile = store.profile;
  if (!profile)
    return renderMessage("Choose a column and click Profile to compute full-data statistics.");
  const filter = (rule) => {
    if (store.profile === profile && !store.loading && !store.profileLoading) store.addFilter(rule);
  };
  const maxCount = profile.histogram?.reduce((max, bin) => Math.max(max, bin.count), 1);
  return dom(
    "div",
    {
      className: "explorer-column-profile native-key-bindings",
      tabIndex: 0,
      attributes: { "data-scrollbar": "auto", "data-scroll-wheel": "" },
    },
    dom(
      "div",
      { className: "explorer-profile-label" },
      profile.label,
      ": exact profile of all ",
      profile.total,
      " matching rows (",
      store.payload.total_rows,
      " total).",
    ),
    dom(
      "div",
      { className: "explorer-profile-stats" },
      dom("span", null, "Type: ", profile.dtype || "mixed"),
      dom("span", null, "Missing: ", profile.nulls),
      dom("span", null, "Distinct: ", profile.distinct),
      profile.min != null
        ? dom(
            "span",
            null,
            "Min: ",
            formatCell(profile.min),
            "; max: ",
            formatCell(profile.max),
            "; mean:",
            " ",
            formatCell(profile.mean),
          )
        : null,
    ),
    profile.histogram?.length
      ? dom(
          "div",
          {
            className: "explorer-profile-bins",
            role: "group",
            attributes: { "aria-label": "Filter all views by histogram range" },
          },
          profile.histogram.map((bin, index) =>
            dom(
              "button",
              {
                key: index,
                className: "btn explorer-profile-bin",
                attributes: { "aria-label": `${bin.min} … ${bin.max} (${bin.count} rows)` },
                title: `${bin.min} … ${bin.max}: ${bin.count} rows`,
                onClick: () =>
                  filter({
                    column: profile.column,
                    operator: "range",
                    min: bin.min,
                    max: bin.max,
                    maxExclusive: index < profile.histogram.length - 1,
                  }),
              },
              dom("span", {
                className: "explorer-bin-bar",
                style: { height: `${Math.max(2, (50 * bin.count) / maxCount)}px` },
              }),
              dom("span", null, bin.count),
            ),
          ),
        )
      : null,
    dom(
      "div",
      { className: "explorer-profile-values" },
      profile.top?.map((entry, index) =>
        dom(
          "button",
          {
            key: index,
            className: "btn",
            title: "Filter all views by this value",
            onClick: () =>
              filter({ column: profile.column, operator: "equals", value: entry.value }),
          },
          formatCell(entry.value),
          " (",
          entry.count,
          ")",
        ),
      ),
    ),
  );
}

function renderDataTools(store) {
  const { payload } = store;
  if (!payload?.paged || !payload.columns.length) return null;
  const current = () => store.payload === payload && !store.loading && !store.profileLoading;
  return dom(
    "div",
    { className: "explorer-data-tools", ref: "dataTools" },
    dom(
      "div",
      { className: "explorer-filter-form" },
      dom(
        "label",
        null,
        "Column",
        " ",
        dom(
          "select",
          {
            className: "input-select",
            value: store.profileColumn,
            onChange: (event) => {
              if (current()) store.setProfileColumn(Number(event.target.value));
            },
          },
          payload.columns.map((name, index) => dom("option", { key: index, value: index }, name)),
        ),
      ),
      dom(
        "select",
        {
          className: "input-select",
          attributes: { "aria-label": "Filter operation" },
          value: store.filterOperator,
          onChange: (event) => {
            if (!current()) return;
            store.filterOperator = event.target.value;
            store._emitUpdate();
          },
        },
        dom("option", { value: "contains" }, "Contains"),
        dom("option", { value: "equals" }, "Equals"),
        dom("option", { value: "range" }, "Numeric Range"),
        dom("option", { value: "missing" }, "Missing"),
        dom("option", { value: "present" }, "Present"),
      ),
      dom("input", {
        className: "input-text native-key-bindings",
        attributes: { "aria-label": "Filter value" },
        placeholder: store.filterOperator === "range" ? "min..max" : "Value",
        value: store.filterValue,
        disabled: ["missing", "present"].includes(store.filterOperator),
        onInput: (event) => {
          if (current()) store.filterValue = event.target.value;
        },
        onKeyDown: (event) => {
          if (event.key === "Enter" && current()) store.applyFilter();
        },
      }),
      dom(
        "button",
        { className: "btn", onClick: () => current() && store.applyFilter() },
        "Apply Filter",
      ),
      dom(
        "button",
        {
          className: "btn",
          onClick: () => {
            if (current()) store.setViewMode("summary");
          },
        },
        "Profile",
      ),
      dom(
        "button",
        { className: "btn", onClick: () => current() && store.refresh() },
        "Refresh Data",
      ),
    ),
    store.filters.length
      ? dom(
          "div",
          { className: "explorer-active-filters" },
          store.filters.map((filter) =>
            dom(
              "button",
              {
                key: filter.column,
                className: "btn",
                title: "Remove this filter",
                onClick: () => current() && store.removeFilter(filter.column),
              },
              payload.columns[filter.column],
              " ",
              filter.operator,
              " ",
              filter.operator === "range"
                ? `${filter.min ?? ""}..${filter.max ?? ""}`
                : (filter.value ?? ""),
              " ",
              "×",
            ),
          ),
          dom(
            "button",
            { className: "btn", onClick: () => current() && store.clearFilters() },
            "Clear Filters",
          ),
        )
      : null,
    store.profileError && store.viewMode !== "summary"
      ? dom("span", { className: "text-error" }, store.profileError)
      : null,
  );
}

// Drill-down trail. Each segment re-evaluates its stored expression; the last
// segment is the current level (non-clickable). Only shown once the user has
// drilled at least one level deep.
function renderBreadcrumb({ store }) {
  const path = store.path;
  if (!Array.isArray(path) || path.length <= 1) {
    return null;
  }
  return dom(
    "div",
    { className: "explorer-breadcrumb" },
    path.map((segment, i) =>
      dom(
        etch.Fragment,
        null,
        i > 0 ? dom("span", { className: "explorer-breadcrumb-sep" }, "›") : null,
        dom(
          "button",
          {
            type: "button",
            className: "explorer-breadcrumb-item",
            disabled: i === path.length - 1,
            title: segment.expression,
            onClick: () => store.path === path && store.navigateTo(i),
          },
          segment.label,
        ),
      ),
    ),
  );
}

function renderViewToolbar({ store }) {
  return dom(
    "div",
    { className: "btn-group explorer-view-toggle" },
    VIEWS.map((v) =>
      dom(
        "button",
        {
          key: v.id,
          className: `btn icon ${v.icon} ${store.viewMode === v.id ? "selected" : ""}`,
          onClick: () => store.setViewMode(v.id),
        },
        v.label,
      ),
    ),
  );
}

function payloadMeta(payload) {
  const kind = payload.kind || "data";
  const details = [];

  if (payload.type) {
    details.push(payload.type);
  }
  if (Array.isArray(payload.shape)) {
    details.push(`shape ${payload.shape.join(" x ")}`);
  }
  if (payload.dtype) {
    details.push(`dtype ${payload.dtype}`);
  }
  if (payload.total_rows != null) {
    details.push(`${payload.total_rows} rows`);
  }
  if (payload.truncated) {
    details.push("truncated");
  }
  if (payload.repr && kind !== "scalar") {
    details.push(payload.repr);
  }

  return { kind, detail: details.join(" | ") };
}

function renderPayloadMeta({ store, view }) {
  const payload = store.payload;
  if (!payload || view !== "grid") {
    return null;
  }
  const meta = payloadMeta(payload);
  return dom(
    "div",
    { className: "explorer-object-meta" },
    dom("span", { className: "explorer-object-type" }, meta.kind),
    dom("span", { className: "explorer-object-repr" }, meta.detail),
  );
}

/**
 * Multi-line expression editor, built the same way as the watch editor.
 * Live edits update the stored expression; Enter confirms / loads,
 * Shift+Enter inserts a newline (keymaps).
 */
class ExpressionEditor {
  constructor(props) {
    this.props = props;
    etch.initialize(this);
    this.didMount();
  }

  didMount() {
    this.editor = lumine.workspace.buildTextEditor({
      softWrapped: true,
      lineNumberGutterVisible: false,
      placeholderText: "Expression to load (e.g. df)",
    });
    this.editor.element.classList.add("explorer-expression");
    // A form control, not a document: the editor draws the shared input box.
    this.editor.element.setAttribute("input", "");
    if (this.props.grammar) {
      lumine.grammars.assignLanguageMode(this.editor.getBuffer(), this.props.grammar.scopeName);
    }
    this._textEditorDisposable = lumine.textEditors.add(this.editor, { role: "input" });
    if (this.props.value) {
      this.editor.setText(this.props.value);
    }
    this.element.appendChild(this.editor.element);
    this.budget = new InputBudget(this.editor, this.element, {
      limit: 64 * 1024,
      label: "Expression",
    });
    AutocompleteConsumer.watchPanelEditor(this.editor);
    this._changeDisposable = this.editor.getBuffer().onDidChangeText(() => {
      // Programmatic setText in update() must not echo back into the store:
      // the emit would re-enter the parent's patch that is applying the very
      // change being echoed.
      if (this._settingText) return;
      this.budget.validate();
      this.props.onChange(this.editor.getBuffer().getTextSnapshot());
    });
    this._commands = lumine.commands.add(this.editor.element, {
      "core:confirm": () => {
        const text = this.budget.read();
        if (text !== undefined) this.props.onConfirm(text);
      },
      "core:cancel": (event) =>
        clearExpressionOrAbortMultiCursor(this.editor, this.props.onChange, event),
      "jupyter-explorer:focus-toolbar": {
        description: "Move focus to the explorer's toolbar.",
        didDispatch: () => this.props.onFocusToolbar?.(),
      },
      "jupyter-explorer:focus-body": {
        description: "Move focus back to the grid of values.",
        didDispatch: () => this.props.onFocusBody?.(),
      },
    });
  }

  update(props) {
    this.props = props;
    this._settingText = true;
    try {
      this.budget.sync(props.value);
    } finally {
      this._settingText = false;
    }
    return etch.update(this);
  }

  destroy() {
    this._changeDisposable?.dispose();
    this._commands?.dispose();
    this._textEditorDisposable?.dispose();
    this.budget?.dispose();
    this.editor?.destroy();
    return etch.destroy(this);
  }

  focus() {
    this.editor?.element?.focus();
  }

  render() {
    return dom("div", { className: "explorer-expression-editor" });
  }
}

class Explorer {
  get plot() {
    return this.refs.plot;
  }

  set plot(component) {
    this.refs.plot = component;
  }

  constructor(props) {
    this.props = props;
    this.destroyed = false;
    this.focusFrame = new AnimationFrame();
    etch.initialize(this);
    this.didMount();
    this.syncBusy();
    this.storeSubscription = this.props.store.onDidUpdate(() => this.update());
  }

  didMount() {
    this._lastFocusToken = this.props.store.focusToken;
    this._bodyCommands = lumine.commands.add(this.refs.body, {
      "jupyter-explorer:focus-expression": {
        description: "Move focus to the box where an expression is typed.",
        didDispatch: () => this.focusExpression(),
      },
      "jupyter-explorer:focus-toolbar": {
        description: "Move focus to the explorer's toolbar.",
        didDispatch: () => this.focusToolbar(),
      },
      "jupyter-explorer:drill-up": {
        description: "Go back out to the value this one was opened from.",
        didDispatch: () => this.props.store.drillUp(),
      },
    });
    this._toolbarCommands = lumine.commands.add(this.refs.toolbar, {
      "jupyter-explorer:toolbar-left": {
        description: "Move to the toolbar control on the left.",
        didDispatch: (event) => this.focusToolbarItem(event, -1),
      },
      "jupyter-explorer:toolbar-right": {
        description: "Move to the toolbar control on the right.",
        didDispatch: (event) => this.focusToolbarItem(event, 1),
      },
      "jupyter-explorer:toolbar-confirm": {
        description: "Activate the toolbar control that has focus.",
        didDispatch: (event) => this.confirmToolbarItem(event),
      },
      "jupyter-explorer:focus-expression": {
        description: "Move focus to the box where an expression is typed.",
        didDispatch: () => this.focusExpression(),
      },
      "jupyter-explorer:focus-body": {
        description: "Move focus back to the grid of values.",
        didDispatch: () => this.focusBody(),
      },
      "jupyter-explorer:focus-filters": {
        description: "Move focus to the linked filters, or the grid when filters are unavailable.",
        didDispatch: () => {
          const first = this.element.querySelector(".explorer-filter-form select");
          if (first) first.focus({ preventScroll: true });
          else this.focusBody();
        },
      },
    });
  }

  // Capture the focus that initiated navigation before the asynchronous
  // query can replace its grid or the user can move to another control.
  update() {
    if (this.destroyed) return Promise.resolve();
    const store = this.props.store;
    if (store.focusToken !== this._lastFocusToken) {
      this._lastFocusToken = store.focusToken;
      this.cancelDrillFocus();
      const document = this.element.ownerDocument;
      const origin = document.activeElement;
      if (this.refs.body.contains(origin) || this.refs.toolbar.contains(origin)) {
        this.drillFocus = { document, origin, path: store.path };
      }
    }
    // Lock the outgoing controls synchronously, including the frame before
    // Etch patches the expression. Unlock only after the new data is mounted.
    if (store.loading || store.profileLoading) this.syncBusy();
    return etch.update(this).then(() => this.didUpdate());
  }

  writeAfterUpdate() {
    this.syncBusy();
  }

  syncBusy() {
    const { loading, profileLoading } = this.props.store;
    const busy = loading || profileLoading;
    if (this.busy === busy) return;
    this.busy = busy;
    this.element.setAttribute("aria-busy", String(busy));
    const document = this.element.ownerDocument;
    for (const control of [this.refs.toolbar, this.refs.dataTools, this.refs.body]) {
      if (!control) continue;
      if (busy && control.contains(document.activeElement)) this.busyFocus = document.activeElement;
      control.inert = busy;
    }
    if (!busy) {
      const origin = this.busyFocus;
      this.busyFocus = null;
      if (
        origin?.isConnected &&
        this.element.contains(origin) &&
        document.hasFocus() &&
        document.activeElement === document.body &&
        !this.drillFocus
      )
        origin.focus({ preventScroll: true });
    }
  }

  didUpdate() {
    if (!this.drillFocus) return;
    const store = this.props.store;
    if (this.busy) return;
    const { document, origin, path } = this.drillFocus;
    this.drillFocus = null;
    const { payload } = store;
    if (!payload || store.path !== path) return;
    this.focusFrame.schedule(document.defaultView, () => {
      if (
        this.element.ownerDocument !== document ||
        !this.element.isConnected ||
        !document.hasFocus() ||
        this.busy ||
        store.path !== path ||
        store.payload !== payload
      )
        return;
      const focused = document.activeElement;
      // Replacing a focused grid can leave focus on the document body.
      if (focused === origin || focused === document.body) this.focusBody();
    });
  }

  cancelDrillFocus() {
    this.drillFocus = null;
    this.busyFocus = null;
    this.focusFrame.cancel();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelDrillFocus();
    this.content = null;
    this.focusFrame.dispose();
    this.storeSubscription?.dispose();
    this._bodyCommands?.dispose();
    this._toolbarCommands?.dispose();
    return etch.destroySync(this);
  }

  focusExpression = () => {
    this.refs.expression?.focus();
  };

  getToolbarItems() {
    const toolbar = this.refs.toolbar;
    if (!toolbar) {
      return [];
    }

    return Array.from(
      toolbar.querySelectorAll("button:not([disabled]), input:not([disabled])"),
    ).filter((item) => item.offsetParent !== null);
  }

  focusToolbar = () => {
    const toolbar = this.refs.toolbar;
    if (!toolbar) {
      return;
    }

    const target =
      toolbar.querySelector(".explorer-view-toggle .btn.selected") ||
      this.getToolbarItems()[0] ||
      toolbar;
    target.focus?.({ preventScroll: true });
  };

  focusToolbarItem(event, direction) {
    event?.stopPropagation?.();
    const items = this.getToolbarItems();
    if (items.length === 0) {
      this.refs.toolbar?.focus({ preventScroll: true });
      return;
    }

    const active = this.element.ownerDocument.activeElement;
    const currentIndex = items.indexOf(active);
    const nextIndex =
      currentIndex === -1
        ? direction > 0
          ? 0
          : items.length - 1
        : (currentIndex + direction + items.length) % items.length;
    items[nextIndex].focus({ preventScroll: true });
  }

  confirmToolbarItem(event) {
    event?.stopPropagation?.();
    const active = this.element.ownerDocument.activeElement;
    if (!this.refs.toolbar?.contains(active)) {
      this.focusToolbar();
      return;
    }

    if (active?.matches?.("button, input")) {
      active.click();
    }
  }

  focusBody = () => {
    const body = this.refs.body;
    if (!body) {
      return;
    }

    const target =
      body.querySelector(".explorer-grid-view:not(.is-hidden) .explorer-canvas-wrap") ||
      body.querySelector(".explorer-grid-view:not(.is-hidden) .explorer-scalar") ||
      body.querySelector(".explorer-table-wrapper") ||
      body.querySelector(".explorer-plot") ||
      body;
    target.focus?.({ preventScroll: true });
  };

  handleStretch = (axisKey, factor) => {
    if (this.refs.plot) {
      this.refs.plot.stretchAxis(axisKey, factor);
    }
  };

  handlePointClick = (rowIndex) => {
    const store = this.props.store;
    if (this.busy) return;
    store.setSelectedRow(store.payload?.row_slots?.[rowIndex] ?? rowIndex);
    store.setViewMode("grid");
  };

  renderBody(store, view, isChart) {
    // One message at most; rendered as a keyed sibling of the data slots
    // rather than replacing them. The body's child used to swap between this
    // fragment and a bare message div, and a fragment replaced by a non-
    // fragment and back corrupts etch's child bookkeeping — the second swap
    // died in insertBefore. The fragment is permanent now; only its keyed
    // children come and go.
    let message = null;
    if (store.error) {
      message = renderMessage(dom("span", { className: "text-error" }, store.error));
    } else if (!store.payload && !store.loading) {
      message = renderMessage([
        dom("div", null, "No data loaded."),
        dom(
          "div",
          { className: "text-subtle" },
          "Put the cursor on a variable (or select an expression) and run “jupyter-explorer:explore”, or use Variables.",
        ),
      ]);
    }
    const hasData = Boolean(store.payload && !message);

    // The slot list is CONSTANT: three keyed divs that are always present and
    // hide via a class. Adding or removing a keyed child next to keyed
    // siblings — and swapping the whole fragment for a message div, which is
    // what this body did first — both corrupt etch's keyed diff and die in
    // insertBefore on a later update. Contents may come and go; slots do not.
    return dom(
      etch.Fragment,
      null,
      dom(
        "div",
        { key: "message", className: `explorer-message-view${message ? "" : " is-hidden"}` },
        message,
      ),
      // Keep the grid mounted while showing other views to avoid rebuilding the table.
      dom(
        "div",
        {
          key: "grid",
          className: `explorer-grid-view${hasData && view === "grid" ? "" : " is-hidden"}`,
        },
        hasData ? renderExplorerGrid(store) : null,
        hasData ? renderGridFooter({ store }) : null,
      ),
      dom(
        "div",
        {
          key: "alt",
          className: `explorer-alt-view${hasData && (view === "summary" || isChart) ? "" : " is-hidden"}`,
        },
        hasData && view === "summary" ? renderSummaryView({ store }) : null,
        hasData && isChart
          ? renderChartPlot({
              store,
              view,
              plotRef: "plot",
              onPointClick: this.handlePointClick,
              onKeyDown: (event) => this.refs.plot?.handleKeyDown(event),
            })
          : null,
        hasData && isChart && store.payload?.paged
          ? dom(
              "div",
              { className: "explorer-pager text-subtle" },
              "Charts use ",
              store.payload.sample_rows,
              " evenly spaced rows from",
              " ",
              store.payload.row_count,
              " matching rows",
              store.payload.sampled ? " (sample)" : " (all rows)",
              ". Filters and profiles cover every matching row.",
            )
          : null,
      ),
    );
  }

  render() {
    // Singleton store, fed explicitly via the explorer command /
    // jupyter-variables. It is intentionally decoupled from jupyter-repl's
    // current-kernel tracking so switching the focused editor never re-renders
    // or reloads the panel.
    if (this.destroyed) return dom("div", { className: "explorer" });
    const store = this.props.store;
    const view = store.viewMode;
    const isChart = view !== "grid" && view !== "summary";
    const hasTable = store.payload && Array.isArray(store.payload.columns);

    // Reuse the committed Etch nodes together. In particular a pending
    // breadcrumb restore must not run on the grid we are navigating away from.
    // The expression editor stays live so a new request can supersede this one.
    if (!this.content || !(store.loading || store.profileLoading)) {
      this.content = {
        toolbar: dom(
          "div",
          { className: "explorer-toolbar-row", ref: "toolbar", tabIndex: 0 },
          renderViewToolbar({ store }),
          renderBreadcrumb({ store }),
          renderPayloadMeta({ store, view }),
          isChart && hasTable
            ? renderChartControls({ store, view, onStretch: this.handleStretch })
            : null,
        ),
        tools: renderDataTools(store),
        body: dom(
          "div",
          { className: "explorer-body", ref: "body", tabIndex: 0 },
          this.renderBody(store, view, isChart),
        ),
      };
    }

    return dom(
      "div",
      { className: "explorer", tabIndex: -1 },
      dom(
        "div",
        { className: "explorer-controls" },
        dom(
          "div",
          { className: "explorer-expression" },
          dom(ExpressionEditor, {
            ref: "expression",
            value: store.expressionSource,
            onChange: store.setExpression,
            onConfirm: store.loadExpression,
            grammar: store.kernel && store.kernel.grammar,
            onFocusToolbar: this.focusToolbar,
            onFocusBody: this.focusBody,
          }),
        ),
        this.content.toolbar,
        this.content.tools,
      ),
      this.content.body,
      dom("span", { className: "dock-refresh-progress", attributes: { "aria-hidden": "true" } }),
    );
  }
}

module.exports = Explorer;
module.exports.plotTheme = plotTheme;
module.exports.themedPlotLayout = themedPlotLayout;
module.exports.ResponsivePlot = ResponsivePlot;
