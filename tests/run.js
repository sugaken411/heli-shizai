// エラーの自動報告などを手元で確かめるテスト（Node.js だけで動く。GAS と画面はまねた環境で動かす）
// 使い方：リポジトリの一番上で  node tests/run.js
for (const f of ["test_server.js", "test_client.js", "test_ui.js", "test_send.js"]) require("./" + f);
