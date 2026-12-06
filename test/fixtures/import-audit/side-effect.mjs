// MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
// import-audit MUST-FAIL fixture (test/LiteUtilsTools.test.js, LU-5): one global written at import time.
globalThis.__litePickIaFixture = 1;
