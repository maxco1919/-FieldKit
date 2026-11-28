/* 把多文件版打包成一个可随身携带的单文件 HTML */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(root, f), 'utf8');

let html = read('index.html');
const css = read('styles.css');
const dataJs = read('data.js');
const appJs = read('app.js');
const mvtJs = read('mvt.js');

/* 注意：这里必须用「函数式」替换。
   如果直接传字符串，替换串里的 $&、$'、$$ 会被当成特殊记号——
   app.js 里全是 $ 和 $$，用字符串替换会把脚本改坏，最后打出一个白页。 */
function put(marker, content) {
  if (!html.includes(marker)) throw new Error('找不到占位符: ' + marker);
  html = html.replace(marker, () => content);
}

put('<link rel="manifest" href="manifest.webmanifest">', '');
put('<link rel="stylesheet" href="styles.css">', '<style>\n' + css + '\n</style>');
put('<script src="data.js"></script>', '<script>\n' + dataJs + '\n</script>');
put('<script src="mvt.js"></script>', '<script>\n' + mvtJs + '\n</script>');
put('<script src="app.js"></script>', '<script>\n' + appJs + '\n</script>');

// 单文件模式下没有 sw.js，注册会失败，直接关掉
put("if ('serviceWorker' in navigator && location.protocol !== 'file:' && !IN_APP) {",
    'if (false) {');

if (/src="(app|data|mvt)\.js"|href="styles\.css"/.test(html)) {
  throw new Error('仍有未内联的外部引用');
}

mkdirSync(join(root, 'dist'), { recursive: true });
const out = join(root, 'dist', '荒野手册.html');
writeFileSync(out, html, 'utf8');

const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(0);
console.log('已生成:', out, '（' + kb + ' KB）');
