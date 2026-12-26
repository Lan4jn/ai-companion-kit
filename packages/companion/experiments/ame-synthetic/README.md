# MIT 引擎合成试验（未上线）

新增 `worker.py` 对接 `createMemoryBrain({backend:'ame', ...})`，受管工厂也支持显式 `createManagedMemoryBrain({backend:'ame', ...})`；仍须可信调用方注入 scope/source 授权，并由工厂进行恢复授权。默认 backend 仍为 legacy，现有应用入口未切换。两个后端采用不同文件名，旧 SQLite 绝不自动迁移或混用。受管恢复必须离线、人工审查并确认，支持 AME 文件和跳过目录绑定的遗忘锁文件。

此独立切片不接生产代码、配置或记忆，必须仅使用合成数据。原 worker 直接依赖 `memory_core.store.Store`、`MemoryEngine`，以及 memories/FTS/vectors/relations 等固定表、独立 scope/source 数据库、保留期、墓碑、历史记录和锁；不能简单替换 engineRoot。两项目不假设同源。

本试验用独立 SQLite 授权账本保存 `(scope, source, evidence, text)`，每次只将已授权单一 scope/source 记录注入 MIT 引擎的内存 SQLiteBackend，调用其 `add_memory` 和 `search_full_text` 做 FTS 排序。删除与墓碑在同一 `BEGIN IMMEDIATE` 事务；写入同时检查墓碑；读取持写锁直到排序结束。调用方提供可信身份和权限映射，映射本身并不认证身份；绝不能将此接口暴露给不可信调用方。重复证据内容相同幂等，不同拒绝。忘记未知证据也留下屏障。

可复现最小合成测试（Python 3.11+，需 SQLite FTS5；在隔离虚拟环境）。范围、wheelhouse 离线安装、许可证证据、`pip check` 预期失败和未审计项见 [依赖核查](DEPENDENCIES-AUDIT.md)：

```sh
python3 -m venv .venv
.venv/bin/pip install --no-deps --require-hashes -r requirements-synthetic.txt
.venv/bin/python -m unittest -v
```

`--no-deps` 只适用于本 FTS 切片：已实际执行的路径未加载向量扩展或 embedding 模型，不能声称完整依赖已安装。包元数据要求 sentence-transformers>=3.0.0、sqlite-vec>=0.1.0，完整部署需要锁定和审计传递依赖、模型权利、潜在下载及外发行为。

许可证证据：PyPI `agent-memory-engine` 0.2.1 wheel 声明 MIT，wheel 内有 MIT LICENSE；SHA-256 `8e343b6da0056b8476d7166ba6d0eafb4fe4c7353a30be8a0e32b052051fec12`，https://pypi.org/project/agent-memory-engine/0.2.1/ 。MIT 发布分发仍需保留版权和许可文本；此处不分发该 wheel。与原 memory-brain 的历史许可冲突无关，亦非法律意见。

新增 worker 覆盖直接 JS adapter 的调用协议，但仍缺生产调用链切换、独立防回滚权威和完整崩溃/并发审计；中文检索除精确子串外，对疑问句按固定常用问句词切分，保守匹配 4–32 个连续汉字的字面片段（最多 8 个），只处理授权且过滤墓碑后的候选；原精确及 FTS 结果优先，超过 256 字的查询返回空。这不是分词或语义检索，短兴趣词、被切断的实体及其他自然表达可能漏召回，也可能出现字面相同但语义无关的误召回；整体质量及大规模性能仍未评估。向量语义、备份/恢复、下游遗忘屏障及物理删除均未完成评估。SQLite secure_delete 不是备份、WAL 或物理介质的擦除保证。依赖许可、供应链和生产安全尚未完整审计；禁止将此试验视为可上线替代，不导入旧数据，不开启生产功能。
