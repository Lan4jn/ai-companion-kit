# AME FTS 合成切片：依赖和许可证核查

范围仅为 `experiments/ame-synthetic/{adapter.py,worker.py}` 当前合成测试中执行的嵌入式 SQLite/FTS 路径；不是 AME 完整包、生产部署、供应链安全或法律审计。不能据此启用生产。未经测试的条件分支、解释器及系统动态库、构建工具、Node 应用、其他 extras、模型及其权利均不在已完成审计范围。

## 依赖证据

| 项目 | 实际状态与固定情况 | 许可证证据和限制 |
|---|---|---|
| `agent-memory-engine` | wheel `agent_memory_engine-0.2.1-py3-none-any.whl`；`requirements-synthetic.txt` 固定 0.2.1 和 SHA-256 `8e343b6da0056b8476d7166ba6d0eafb4fe4c7353a30be8a0e32b052051fec12`；本地 wheel 实测哈希一致 | wheel `agent_memory_engine-0.2.1.dist-info/METADATA` 的 `License: MIT` 及 `licenses/LICENSE`，版权 2026 xjf。分发其副本或实质部分须保留版权及许可文本。来源：[PyPI 0.2.1](https://pypi.org/project/agent-memory-engine/0.2.1/)；哈希不证明作者身份或包的安全性 |
| `sentence-transformers>=3.0.0`、`sqlite-vec>=0.1.0` | wheel METADATA 的**必需**依赖；故意未装，仅实测切片可以缺省它们，`pip check` 明确报缺少两者；既未解析也未固定传递闭包 | 具体版本、工件哈希、许可和全部传递依赖**尚未核查**；不能称为完整包的合规安装 |
| Python 标准库及 `sqlite3`/SQLite FTS5 | 必需的非 pip 运行时；实际验证 CPython 3.14.9、SQLite 3.53.1、FTS5 可用；版本、构建和系统共享库未锁定，非跨平台可复现镜像 | [Python 3.14 许可证](https://docs.python.org/3.14/license.html)：PSF License v2，含其他组件许可；[SQLite 版权声明](https://www.sqlite.org/copyright.html)称 SQLite 核心为公有领域，具体二进制及其他编入/链接的组件需分别审查 |
| pip | 隔离 venv 安装工具，验证时 26.2.2；不作为 worker 必需运行库，未固定或审计其自身依赖 | 此记录不代表 pip 及其供应链许可证已审计 |

wheel 还声明 `api`、`dev`、`mcp`、`remote` extras；均未安装、未锁定、未审计。wheel 的 `sqlite_backend.py` 在默认启用时尝试动态导入 `sqlite_vec`，缺失时退回；`embedding/local_provider.py` 在调用模型时才尝试导入 `sentence_transformers`；`storage/remote_backend.py` 对 `grpc` 与生成的 protobuf 导入有可选回退。干净环境中即使有尝试导入，不等于成功加载或可使用该功能。

## 离线可复现的切片安装

在 `experiments/ame-synthetic` 目录运行，先从可信来源取得上表**完全同名** wheel，存入独立 wheelhouse；必须自行验证取得渠道。以下安装只锁 Python 第三方 wheel，不锁 OS、Python、SQLite 或 pip；不同版本系统还需重新验证。不要将此 venv 用于其他功能或接入生产配置/数据：

```sh
python3 -m venv /path/to/isolated-ame-venv
/path/to/isolated-ame-venv/bin/python -m pip install --no-index --find-links /path/to/wheelhouse --only-binary=:all: --no-deps --require-hashes -r requirements-synthetic.txt
/path/to/isolated-ame-venv/bin/python -c 'import sqlite3; c=sqlite3.connect(":memory:"); c.execute("create virtual table f using fts5(x)"); print(sqlite3.sqlite_version)'
/path/to/isolated-ame-venv/bin/python -m unittest -v
/path/to/isolated-ame-venv/bin/python -m pip check
```

`pip check` 在此刻意不完整环境应非零，提示两个必需依赖未安装；它不是成功验证。若需要标准完整 AME 安装，必须为目标平台重新解析所有必需/启用 extras 的传递依赖，审查每个工件许可证和原生库、固定版本及哈希、离线安装并通过 `pip check`，另行审查模型、下载和外发；本清单不适用。不得仅删除 `--no-deps` 并称已锁定。

## 验证记录与限制

使用全新隔离 venv 从本地 wheelhouse 离线按 SHA 安装，`pip list` 仅含 AME 和 pip；FTS5 创建成功。首次合成 unittest 4 项通过。随后并行工作期间测试文件发生变化，重新运行带 `sitecustomize` 退出时 `sys.modules` 快照的测试，共 5 项中 `test_natural_question_finds_specific_topic` 失败（返回空列表），其余 4 项通过；当时的代码快照未固定，无法确定失败根因。动态记录覆盖主进程及正常退出的 worker 子进程，13 个进程快照中的 site-packages 模块仅见 `agent_memory`，未见其他第三方 site-packages 模块；不覆盖未执行路径、失败导入尝试、提前移除的模块或原生系统库，不能证明全功能最小闭包。合成测试仅证明所执行路径在该环境可运行，不证明生产安全、中文语义质量或其他 Python/SQLite 版本兼容。

独立复测：CPython 3.11.6 新建隔离 venv，离线安装上表哈希固定 wheel；`env -i PATH=/usr/bin:/bin HOME=/root/.hermes/cache/scratch TMPDIR=/root/.hermes/cache/scratch PYTHONDONTWRITEBYTECODE=1 /root/.hermes/cache/scratch/ame-independent-venv/bin/python repeat_synthetic.py` 退出 0。三次串行、三次并发运行各 6 项均通过，输入文件前后 SHA-256 不变，脚本显式汇报所有退出码且任何失败都会使其非零。当前 `worker.py` SHA-256 为 `f816b66af2748d0dcd81aa24ecb4b6becd98633141b0de6d802ab74d7c619a84`；先前失败版本的哈希缺失，因此并行修改只是可能解释，不能断言已定位根因或证明不存在偶发问题。本次没有修改检索实现，短词和语义限制仍如 README 所述。

独立复核：使用 `/usr/bin/python3` 3.11.6 新建隔离 venv，从本机缓存 wheel 以 `--no-index --only-binary=:all: --no-deps --require-hashes` 安装；AME wheel SHA-256 与上表一致，SQLite 3.42.0 可创建 FTS5 表。当前合成测试 6 项全部通过；`pip check` 仍如预期报缺失两个元数据要求的依赖。此环境另有 venv 自带 setuptools 和 pip，不作为 worker 路径必要依赖的证明。本机所查 pip 缓存、scratch 和此实验目录未发现这两个依赖的 wheel；这不是全机或供应链的穷尽检索。此验证不解决完整 AME 包依赖，也不授权生产使用。
