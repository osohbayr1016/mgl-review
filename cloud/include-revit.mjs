import { copyFile, mkdir } from 'node:fs/promises';

// PDF.js versions are derived from build.mjs. Keep the Windows-only package
// independent so an add-in refresh doesn't invalidate cached drawing workers.
const archive = new URL('../revit/MglReviewBridge.zip', import.meta.url);
const target = new URL('./dist/api/revit/', import.meta.url);
for (const name of ['pdf-pick.mjs', 'pdf-dimensions.mjs', 'revit-pick.mjs', 'revit-title.mjs', 'raster-pick.mjs', 'split-view.mjs', 'sheet-turn.mjs', 'mentions.mjs', 'reply-screenshot.mjs',
  'revit-bridge.mjs', 'revit-sync.mjs', 'revision-check.mjs', 'smart-sync.css', 'page-scale.mjs', 'scale-dialog.mjs']) {
  await copyFile(new URL('../web/' + name, import.meta.url), new URL('./dist/static/' + name, import.meta.url));
}
try {
  await mkdir(target, { recursive: true });
  await copyFile(archive, new URL('MglReviewBridge.zip', target));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.warn('Revit package absent. Run revit/Package.ps1 or preserve the live ZIP before deploying Pages.');
}
