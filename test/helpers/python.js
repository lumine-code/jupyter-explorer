"use strict";

const { execFileSync } = require("node:child_process");

// All live suites must use the requested environment. Falling back to a
// system interpreter can silently skip Arrow even though the kernel has it.
function findPython() {
  if (process.env.LUMINE_TEST_LIVE_PYTHON !== "true") return null;
  const selected = process.env.LUMINE_TEST_PYTHON || process.env.LUMINE_EXPLORER_TEST_PYTHON;
  for (const name of selected ? [selected] : ["python", "python3"]) {
    try {
      execFileSync(name, ["-c", "import sys; sys.exit(sys.version_info.major != 3)"], {
        windowsHide: true,
        timeout: 10000,
        stdio: "ignore",
      });
      return name;
    } catch (error) {
      if (selected)
        throw new Error("Cannot start the chosen Python 3 interpreter.", { cause: error });
    }
  }
  throw new Error("Live Python integration was enabled, but Python 3 is unavailable.");
}

module.exports = findPython();
