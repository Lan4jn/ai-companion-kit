# AME 可选 sqlite-vec 隔离实验（未完成完整依赖）

此目录的 worker 与 adapter 使用 `agent_memory.models` 和 `agent_memory.storage.sqlite_backend.SQLiteBackend`，且构建时明确 `prefer_sqlite_vec=False`，FTS 搜索不需要向量扩展；不会因安装 sqlite-vec 自动切换成向量检索。`smoke_sqlite_vec.py` 是独立的合成向量扩展测试，不调用生产数据或模型。`sentence-transformers` 是 AME wheel 的必需元数据依赖，本切片仍然缺少它，**不是完整安装、不应启用生产**。

## 哈希限定与许可证据

`requirements-fts-vec-linux-x86_64.txt` 只适用于所列 wheel：

- `agent_memory_engine-0.2.1-py3-none-any.whl`，SHA-256 `8e343b6da0056b8476d7166ba6d0eafb4fe4c7353a30be8a0e32b052051fec12`；METADATA 声明 MIT，wheel 含 LICENSE。
- `sqlite_vec-0.1.9-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.manylinux1_x86_64.whl`，SHA-256 `1515727990b49e79bcaf75fdee2ffc7d461f8b66905013231251f1c8938e7786`；METADATA 的 License 字段写 `MIT License, Apache License, Version 2.0`，wheel 不含单独 LICENSE 文件。该字段不能确认许可选择、许可文本是否齐全或原生二进制的第三方许可；分发前须核对上游许可、版权通知及嵌入依赖。来源：[PyPI AME](https://pypi.org/project/agent-memory-engine/0.2.1/)、[PyPI sqlite-vec](https://pypi.org/project/sqlite-vec/0.1.9/)。哈希校验不证明发布者身份、安全性或法律合规。

## 离线安装和测试

独立 wheelhouse 需从可信来源预先取得上述两个同名 wheel；以下命令在本目录运行，路径须由操作者指定为非生产临时目录：

```sh
python3 -m venv /path/to/isolated-venv
/path/to/isolated-venv/bin/python -m pip install --no-index --find-links /path/to/wheelhouse --only-binary=:all: --no-deps --require-hashes -r requirements-fts-vec-linux-x86_64.txt
/path/to/isolated-venv/bin/python smoke_sqlite_vec.py
/path/to/isolated-venv/bin/python -m unittest -v
/path/to/isolated-venv/bin/python -m pip check
```

验证：Linux x86_64、CPython 3.11.6、SQLite 3.42.0，全新 venv 离线 hash 安装成功；独立 vec0 向量插入与最近邻返回 `nearest=1`，6 项 AME 合成测试通过；`pip check` 退出 1，报告缺少 sentence-transformers。Python、SQLite、系统库、pip 和 Node 未锁定；该记录不是完整环境重建或供应链审计。运行时不要使用真实聊天、账号或配置。

尝试对 PyPI 上 `agent-memory-engine==0.2.1` 作 pip `--dry-run --ignore-installed --only-binary` 解析，240 秒超时且没有完整报告；期间候选 sentence-transformers 的 torch 依赖引入 Linux CUDA 依赖，未形成经验证的锁定闭包。未下载模型。若继续，需要在明确目标平台和 CPU/GPU 方案后解析全部 wheel，逐一固定版本及哈希、审查完整许可证/原生库，在全新隔离环境离线安装并通过 `pip check` 和合成调用；额外审查模型权利和联网行为。不能通过删除 `--no-deps` 或伪造包元数据解决依赖。
