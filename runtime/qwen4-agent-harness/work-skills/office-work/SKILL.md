---
name: office-work
description: Creates and edits Word DOCX, Excel XLSX, PowerPoint PPTX and PDF files locally. Use for office documents, spreadsheets, slides, CSV analysis or document conversion.
---
# Local Office work

- Read existing binary documents using `mcp__documents__read_document`; inspect workbook sheets/formulas with `mcp__documents__inspect_spreadsheet`.
- Create a Python script with the native write tool, then execute it with pwsh: `& $env:DSH_WORK_PYTHON .\your_script.py`. Do not use the system Python or install packages during normal work.
- Available libraries: `docx` (python-docx), `openpyxl`, `pptx` (python-pptx), `pypdf`, `PIL`, `markitdown`, and the standard library.
- Save outputs under the current workspace using new names. Preserve originals and formulas; do not execute macros or change external links. Ask before overwriting.
- XLSX: use openpyxl; formulas are stored but not recalculated by this library. Verify numeric calculations separately in Python. Do not promise cached formula results are fresh.
- DOCX: use python-docx with heading styles, readable tables and explicit source links. Reopen the saved file and verify paragraphs/tables.
- PPTX: use python-pptx with concise slides and consistent fonts. Verify slide count and extracted text. Programmatic checks do not establish visual layout quality.
- PDF: use pypdf for page counts, extraction, splitting or merging to new files. For webpage-to-PDF, use the browser PDF tool. Scanned PDFs require OCR not included in this preset; report this instead of inventing content.
- Never upload documents to a converter. Run basic checks and report exact output paths, performed checks, and unsupported features.
