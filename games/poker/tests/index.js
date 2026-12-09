/**
 * 让 `node --test tests/` 也能跑全部用例。
 *
 * Node 24 把 `--test` 的位置参数当 glob 处理，传目录不会自动展开，
 * 但会把 `tests` 当模块解析到本文件（目录 -> index.js）。这里把各测试文件引进来，
 * 于是 `node --test tests/`、`node --test`、`npm test` 三种跑法都是同一批用例。
 */
import './evaluator.test.mjs';
import './engine.test.mjs';
import './equity.test.mjs';
import './ai.test.mjs';
