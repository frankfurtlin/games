/* `node --test tests/` 的入口。
 *
 * Node 24 的测试运行器不再接受"裸目录"作为位置参数（会当成模块路径去 require），
 * 而交付要求里 package.json 的 test 脚本就是 `node --test tests/`。
 * 这里靠 CommonJS 的目录解析（tests/package.json 的 main）把目录指到这个汇总文件，
 * 三条测试文件各自 import 一次，等价于 `node --test "tests/*.test.mjs"`。
 */
import './hand.test.mjs';
import './engine.test.mjs';
import './ai.test.mjs';
