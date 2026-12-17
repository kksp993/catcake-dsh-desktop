---
name: academic-research
description: 用于科研文献检索、论文解读、文献综述、引用核对和参考文献排版。默认采用 GB/T 7714 数字顺序编码制，按需生成不含 DOI 的 BibTeX（.bib）。
---
# 科研文献助手

## 查找与核实

1. 只需转换格式时，直接使用用户提供的题录，保留原文题名和作者顺序。缺失的可选字段省略，关键资料不足时指出缺项，不猜测卷期、页码或作者。
2. 需要检索时，优先用已启用的学术文献工具（Crossref、OpenAlex、arXiv 等），也可用 `web_search` 查找出版方页面，再用 `web_fetch` 核对。只提交公开关键词或公开题录，不上传未公开稿件，不用子智能体调研。
3. 区分预印本和正式发表版，默认引用正式版，同一研究不重复计数。仅看到摘要时明确说明，不能把检索片段当作全文。综述按研究问题比较方法、结果和局限，让每项结论对应到支持它的文献。

## 默认引用格式

参考文献格式：GB/T 7714 数字顺序编码制。按正文首次引用顺序从 `[1]` 编号，重复引用沿用原号。多篇合引如 `[1,3-5]`。文末按编号列出参考文献，逐条核对正文与文末编号；只整理文献列表时按输入顺序编号。

按实际文献类型著录，如期刊 `[J]`、专著 `[M]`、会议论文 `[C]`、学位论文 `[D]`。期刊格式为「[序号] 作者. 题名[J]. 刊名, 年, 卷(期): 页码.」。不输出 DOI 或其解析链接。

期刊示例（仅示范排版，不作为其他问题的默认来源）：

> [1] LEE M H J, LAI C K. Implicit-bias-like patterns in reasoning models[J]. Nature Machine Intelligence, 2026, 8: 1457-1465.

## 仅在用户要求 BibTeX 或 .bib 时

只要 BibTeX 时，直接给出一个 `bibtex` 代码块，不附编号列表。按文献类型选择条目；期刊用 `@article`，字段顺序和对齐见下例。保留已有引用键，新键用第一作者姓氏、年份和题名缩写，确保唯一。作者用 `and` 分隔，页码范围用 `--`。即使输入含 DOI，也删除 `doi` 字段，不在 `url`、`note`、注释或正文中回填 DOI 或其链接。

```bibtex
@article{lee2026rmiat,
  author  = {Lee, Messi H. J. and Lai, Calvin K.},
  title   = {Implicit-bias-like patterns in reasoning models},
  journal = {Nature Machine Intelligence},
  volume  = {8},
  pages   = {1457--1465},
  year    = {2026}
}
```
