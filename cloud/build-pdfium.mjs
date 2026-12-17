import { cp, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const vendor = 'node_modules/@embedpdf/pdfium';

export async function buildPDFium() {
  const [wrapper, wasm, worker] = await Promise.all([
    readFile(path(`${vendor}/dist/index.browser.js`), 'utf8'),
    readFile(path(`${vendor}/dist/pdfium.wasm`)),
    readFile(path('../web/pdfium-worker.mjs'))
  ]);
  const version = createHash('sha256').update(wrapper).update(wasm).update(worker)
    .update(await readFile(import.meta.filename)).digest('hex').slice(0, 20);
  const output = `dist/static/pdfium/${version}`;
  await mkdir(path(output), { recursive: true });
  // Emscripten services PDFium's allocator growth. Abort rendering if it cannot
  // grow so a partially painted sheet is never accepted as a successful tile.
  function patch(source, before, after) {
    if (source.split(before).length !== 2) throw Error('Review PDFium memory growth integration');
    return source.replace(before, after);
  }
  let bounded = patch(wrapper, '      2147483648;', '      384 * 1024 ** 2;');
  bounded = patch(bounded, '        return false;\n      }\n  \n      // Loop through potential heap size increases',
    '        throw new RangeError("PDFium memory budget exceeded");\n      }\n\n      // Loop through potential heap size increases');
  bounded = patch(bounded, '      return false;\n    };\n\n  var ENV',
    '      throw new RangeError("PDFium memory allocation failed");\n    };\n\n  var ENV');
  await Promise.all([
    build({ stdin: { contents: bounded, sourcefile: 'pdfium.mjs' }, outfile: path(`${output}/pdfium.mjs`),
      format: 'esm', platform: 'browser', target: 'es2023', minify: true, legalComments: 'inline' }),
    cp(path(`${vendor}/dist/pdfium.wasm`), path(`${output}/pdfium.wasm`)),
    cp(path(`${vendor}/LICENSE`), path(`${output}/LICENSE`)),
    cp(path(`${vendor}/LICENSE.pdfium`), path(`${output}/LICENSE.pdfium`)),
    cp(path('../web/pdfium-worker.mjs'), path(`${output}/worker.mjs`))
  ]);
  return `./pdfium/${version}/worker.mjs`;
}
