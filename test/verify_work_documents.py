"""Focused checks for document extraction and the workspace path boundary."""

from pathlib import Path
import tempfile

from docx import Document
from openpyxl import Workbook
from pptx import Presentation

import document_tools


def verify_documents():
    parent = Path.home() / "qwen4-dsh-workspace"
    with tempfile.TemporaryDirectory(prefix="document-check-", dir=parent) as temporary_directory:
        document_tools.workspace_root = Path(temporary_directory).resolve()
        workspace = document_tools.workspace_root

        document = Document()
        document.add_heading("Document verification", 0)
        document.add_paragraph("LOCAL DOCUMENT 7740")
        document.save(workspace / "sample.docx")

        workbook = Workbook()
        worksheet = workbook.active
        worksheet.title = "Orders"
        worksheet.append(["paid_orders", "quantity", "revenue_cents"])
        worksheet.append([3, 6, 7740])
        workbook.save(workspace / "sample.xlsx")
        workbook.close()

        presentation = Presentation()
        slide = presentation.slides.add_slide(presentation.slide_layouts[0])
        slide.shapes.title.text = "LOCAL SLIDE 7740"
        presentation.save(workspace / "sample.pptx")

        document_text = document_tools.read_document("sample.docx")["untrusted_document_text"]
        assert "LOCAL DOCUMENT 7740" in document_text, document_text
        assert "7740" in document_tools.read_document("sample.xlsx")["untrusted_document_text"]
        assert "LOCAL SLIDE 7740" in document_tools.read_document("sample.pptx")["untrusted_document_text"]
        assert document_tools.inspect_spreadsheet("sample.xlsx")["sheets"] == ["Orders"]
        assert document_tools.inspect_spreadsheet("sample.xlsx", "Orders", 2, 1)["rows"] == [["3", "6", "7740"]]
        sample_text = document_tools.read_document("sample.docx", max_characters=5)
        assert sample_text["next_offset"] == 5
        outside_file = Path(__file__).resolve()
        try:
            document_tools.resolve_document(str(outside_file))
        except ValueError:
            pass
        else:
            raise AssertionError("Document bridge accepted an out-of-workspace file")
        try:
            document_tools.resolve_document(str(workspace / ".." / outside_file.name))
        except (ValueError, FileNotFoundError):
            pass
        else:
            raise AssertionError("Document bridge accepted path traversal")
    print("PASS: local DOCX/XLSX/PPTX extraction, spreadsheet preview, pagination and outside-path rejection")


if __name__ == "__main__":
    verify_documents()
