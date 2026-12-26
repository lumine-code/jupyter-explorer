/** @jsx etch.dom */
const etch = require("@lumine-code/etch");
const { CanvasGrid } = require("@lumine-code/canvas-grid");
const { PAGE_SIZE } = require("./explorer-store");

function columnsForPayload(payload, { sortColumn = null, sortDirection = 0 } = {}) {
  return payload.columns.map((label, index) => ({
    key: index,
    label,
    ...(index === sortColumn ? { sortDirection } : null),
  }));
}

function rowHeaderFormatter(payload) {
  return ({ windowRow, record }) =>
    payload.paged
      ? (record?._explorer?.index ?? windowRow)
      : payload.index
        ? payload.index[windowRow]
        : windowRow;
}

function callbacks(props, grid = null) {
  return {
    formatRowHeader: rowHeaderFormatter(props.payload),
    onSelectionChange: (...args) => {
      if (props.selectedRow != null) props.onClearSelected?.();
      props.onSelectionChange?.(...args);
    },
    onConfirm: ({ windowRow, record }) => {
      const metadata = props.payload.paged
        ? record?._explorer?.navigation
        : props.navMeta?.[windowRow];
      if (metadata?.expandable && typeof props.onDrill === "function") {
        if (grid) lumine.scrollbars.reveal(grid.scrollElement);
        props.onDrill(windowRow, grid?.captureState() || null);
      }
    },
    onSort: props.onSort,
    onError: (error) =>
      error.name !== "AbortError" &&
      lumine.notifications.addError("Data Explorer grid failed", {
        detail: error.message,
        dismissable: true,
      }),
  };
}

function gridOptions(props) {
  return {
    className: "explorer-canvas-wrap",
    commandPrefix: "jupyter-explorer",
    ariaLabel: "Data explorer grid",
    columns: columnsForPayload(props.payload, props),
    ...(props.payload.paged
      ? { rowCount: props.payload.row_count, pageSize: PAGE_SIZE, fetchRows: props.fetchRows }
      : { rows: props.payload.rows }),
    copyRows: false,
    clipboard: lumine.clipboard,
    ...callbacks(props),
  };
}

/**
 * Etch-compatible mapping between explorer payloads and the host-neutral grid.
 * CanvasGrid remains the sole owner of DOM, selection, scrolling, and teardown.
 */
class ExplorerCanvasGrid extends CanvasGrid {
  constructor(props) {
    super(gridOptions(props));
    this.props = props;
    const scrollbar = lumine.scrollbars.attach(this.scrollElement, { policy: "auto" });
    if (scrollbar) this.disposables.push(scrollbar);
    this.disposables.push(lumine.scrollbars.bindGrid(this));
    this.disposables.push(
      lumine.scrollbars.observe(this.scrollElement, (geometry) => {
        this.setScrollEndInset(geometry.scrollEndInset || 0);
      }),
      this.onDidNavigate(() => lumine.scrollbars.reveal(this.scrollElement)),
      lumine.views.addWindowParticipant(this.element, {
        prepareWindowChange: () => this.getScrollState(),
        didAttachToWindow: ({ document }) => this.bindDocument(document),
        didChangeWindow: ({ targetWindow, state }) => {
          this.bindDocument(targetWindow.getDocument());
          this.setScrollState(state);
        },
        cancelWindowChange: ({ state }) => this.setScrollState(state),
      }),
    );
    this.consumedRestoreState = null;
    this.updateOptions(callbacks(props, this));
    this.applyExternalState(null);
  }

  update(props) {
    if (this.destroyed) return Promise.resolve();
    const previous = this.props;
    this.props = props;
    this.updateOptions(callbacks(props, this));

    if (previous.payload !== props.payload) {
      const data = {
        columns: columnsForPayload(props.payload, props),
        ...(props.payload.paged
          ? { rowCount: props.payload.row_count, fetchRows: props.fetchRows, pageSize: PAGE_SIZE }
          : { rows: props.payload.rows }),
      };
      if (props.payload.paged) this.setData(data);
      else this.setRows(data);
    }
    this.applyDecorations();
    this.applyExternalState(previous);
    return Promise.resolve();
  }

  applyDecorations() {
    const matches = this.props.searchMatches || [];
    const current =
      this.props.searchCurrentIndex >= 0 ? matches[this.props.searchCurrentIndex] : null;
    this.setHighlights(matches, current);
    this.setHighlightRow(this.props.selectedRow);
  }

  applyExternalState(previous) {
    const restoreState = this.props.restoreState;
    if (!restoreState) this.consumedRestoreState = null;
    if (restoreState && restoreState !== this.consumedRestoreState) {
      this.consumedRestoreState = restoreState;
      this.restoreState(restoreState);
      this.props.onRestored?.();
      return;
    }
    if (
      this.props.selectedRow != null &&
      (!previous || previous.selectedRow !== this.props.selectedRow)
    ) {
      this.scrollRowIntoView(this.props.selectedRow);
      if (previous) lumine.scrollbars.reveal(this.scrollElement);
    }
  }

  destroy() {
    const props = this.props;
    this.props = null;
    props?.onDestroy?.(this);
    super.destroy();
    return Promise.resolve();
  }
}

function renderExplorerGrid(store) {
  const payload = store.payload;
  const current = () => payload === store.payload && !store.loading && !store.profileLoading;
  if (!payload) return null;
  if (!Array.isArray(payload.rows) || !Array.isArray(payload.columns)) {
    return (
      <div
        className="explorer-scalar native-key-bindings"
        tabIndex={0}
        attributes={{ "data-scrollbar": "auto" }}
      >
        <pre>{payload.repr || "No tabular representation"}</pre>
      </div>
    );
  }
  return (
    <ExplorerCanvasGrid
      ref={store.setActiveGrid}
      payload={payload}
      fetchRows={(request) => store.fetchRows({ ...request, payload })}
      navMeta={payload.navmeta}
      onDrill={(row, state) => current() && store.drillInto(row, state)}
      restoreState={store.loading ? null : store.pendingRestore}
      onRestored={() => store.clearPendingRestore()}
      onDestroy={(grid) => {
        if (store.activeGrid === grid) store.setActiveGrid(null);
      }}
      selectedRow={store.selectedRow}
      searchMatches={store.searchMatches}
      searchCurrentIndex={store.searchCurrentIndex}
      sortColumn={store.sortColumn}
      sortDirection={store.sortDirection}
      onSort={(...args) => current() && store.sortByColumn(...args)}
      onClearSelected={() => current() && store.setSelectedRow(null)}
    />
  );
}

module.exports = { ExplorerCanvasGrid, gridOptions, renderExplorerGrid };
