---
name: pdf
description: Extract text and tables, generate, merge, split or reorder PDF documents.
metadata:
  activation: {keywords: ["pdf"]}
  display-name: PDF Tools
---
# PDF Tools

1. Inventory page count, dimensions, rotation and text coverage. Sample pages before choosing text extraction or OCR. Maintain page references, distinguish scanned text from verified text and check table column alignment.
2. For page operations, map requested one-based pages to library indices, preserve order and use a copy. Use pypdf for page assembly or ReportLab with embedded language-appropriate fonts for generation when available. Respect document access controls. Warn before transformations that invalidate signatures.
3. Reopen the output, verify page count and order, and sample rendered pages for clipping, missing glyphs and orientation.
