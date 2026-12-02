const fs = require('node:fs');
const path = require('node:path');

// WebGPU's D3D12 shader compiler; the app never uses WebGPU and ANGLE's D3D11 path does not load them.
const DROPPED = ['dxcompiler.dll', 'dxil.dll'];

// Fails when none is found, so an Electron upgrade that renames them is noticed instead of silently shipping them.
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const removed = DROPPED.filter((name) => {
    const file = path.join(context.appOutDir, name);
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file);
    return true;
  });
  if (removed.length === 0)
    throw new Error(`afterPack: none of ${DROPPED.join(', ')} found in ${context.appOutDir}`);
};
