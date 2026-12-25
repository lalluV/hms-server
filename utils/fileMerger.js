const { PDFDocument } = require("pdf-lib");
const sharp = require("sharp");
const fs = require("fs");
const path = require("path");

class FileMerger {
  constructor() {
    this.supportedImageFormats = [
      ".jpg",
      ".jpeg",
      ".png",
      ".bmp",
      ".tiff",
      ".tif",
      ".webp",
      ".heic",
      ".heif",
    ];
    this.supportedPdfFormats = [".pdf"];
  }

  /**
   * Check if file is a supported image format
   */
  isImageFile(filename) {
    const ext = path.extname(filename).toLowerCase();
    return this.supportedImageFormats.includes(ext);
  }

  /**
   * Check if file is a supported PDF format
   */
  isPdfFile(filename) {
    const ext = path.extname(filename).toLowerCase();
    return this.supportedPdfFormats.includes(ext);
  }

  /**
   * Convert image to PDF page
   */
  async imageToPdfPage(imageBuffer, imageFormat = "jpeg") {
    try {
      // About 200 dpi on A4, so printed text stays readable.
      const processedImage = await sharp(imageBuffer)
        .rotate()
        .resize(2339, 2339, { fit: "inside", withoutEnlargement: true })
        .toFormat(imageFormat)
        .toBuffer();

      // Create a new PDF document for the image
      const pdfDoc = await PDFDocument.create();

      // Embed the image
      let image;
      if (imageFormat === "jpeg" || imageFormat === "jpg") {
        image = await pdfDoc.embedJpg(processedImage);
      } else {
        image = await pdfDoc.embedPng(processedImage);
      }

      // An A4 page turned to match the picture.
      const { width, height } = image.scale(1);
      const size = width > height ? [842, 595] : [595, 842];
      const page = pdfDoc.addPage(size);
      const scale = Math.min(size[0] / width, size[1] / height);
      const scaledWidth = width * scale;
      const scaledHeight = height * scale;

      page.drawImage(image, {
        x: (size[0] - scaledWidth) / 2,
        y: (size[1] - scaledHeight) / 2,
        width: scaledWidth,
        height: scaledHeight,
      });

      return await pdfDoc.save();
    } catch (error) {
      console.error("Error converting image to PDF:", error);
      throw new Error(`Failed to convert image to PDF: ${error.message}`);
    }
  }

  /**
   * Merge multiple files into a single PDF
   */
  async mergeFilesToPdf(files) {
    try {
      // Create a new PDF document
      const mergedPdf = await PDFDocument.create();

      // Process each file
      for (const file of files) {
        if (this.isPdfFile(file.originalname)) {
          // Handle PDF files
          await this.addPdfToDocument(mergedPdf, file.buffer);
        } else if (this.isImageFile(file.originalname)) {
          // Handle image files
          await this.addImageToDocument(
            mergedPdf,
            file.buffer,
            file.originalname
          );
        } else {
          console.warn(`Unsupported file format: ${file.originalname}`);
        }
      }

      // Return the merged PDF as buffer
      return await mergedPdf.save();
    } catch (error) {
      console.error("Error merging files:", error);
      throw new Error(`Failed to merge files: ${error.message}`);
    }
  }

  /**
   * Add PDF pages to the merged document
   */
  async addPdfToDocument(mergedPdf, pdfBuffer) {
    try {
      // Load the PDF
      const pdfDoc = await PDFDocument.load(pdfBuffer);

      // Get all pages from the PDF
      const pages = await mergedPdf.copyPages(pdfDoc, pdfDoc.getPageIndices());

      // Add each page to the merged document
      pages.forEach((page) => {
        mergedPdf.addPage(page);
      });
    } catch (error) {
      console.error("Error adding PDF to document:", error);
      throw new Error(`Failed to add PDF: ${error.message}`);
    }
  }

  /**
   * Add image to the merged document
   */
  async addImageToDocument(mergedPdf, imageBuffer, filename) {
    try {
      // Convert image to PDF page
      const imagePdfBuffer = await this.imageToPdfPage(imageBuffer);

      // Load the image PDF
      const imagePdf = await PDFDocument.load(imagePdfBuffer);

      // Get the page from the image PDF
      const [page] = await mergedPdf.copyPages(imagePdf, [0]);

      // Add the page to the merged document
      mergedPdf.addPage(page);
    } catch (error) {
      console.error("Error adding image to document:", error);
      throw new Error(`Failed to add image: ${error.message}`);
    }
  }

  /**
   * Validate files before merging
   */
  validateFiles(files) {
    if (!files || files.length === 0) {
      throw new Error("No files provided for merging");
    }

    const validFiles = files.filter(
      (file) =>
        this.isPdfFile(file.originalname) || this.isImageFile(file.originalname)
    );

    // Refuse the whole request rather than leave a page out silently.
    if (validFiles.length !== files.length) {
      const bad = files.find((file) => !validFiles.includes(file));
      throw new Error(
        `Cannot merge ${bad.originalname}. Supported formats: PDF, JPG, PNG, BMP, TIFF, WEBP, HEIC`
      );
    }

    return validFiles;
  }

  /**
   * Get file information for logging
   */
  getFileInfo(files) {
    return files.map((file) => ({
      name: file.originalname,
      size: file.size,
      type: this.isPdfFile(file.originalname) ? "PDF" : "Image",
      mimetype: file.mimetype,
    }));
  }
}

module.exports = FileMerger;
