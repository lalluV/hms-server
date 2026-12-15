const express = require("express");
const multer = require("multer");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { v4: uuidv4 } = require("uuid");
const dotenv = require("dotenv");
const FileMerger = require("../utils/fileMerger");
const { scanLabReport } = require("../services/labReportScanService");

dotenv.config();

const router = express.Router();
const { applyEntitlementsNoTenantDb } = require("../utils/applyTenantEntitlements");

applyEntitlementsNoTenantDb(router, { moduleKey: "core", useAuth: "flexible" });

// Configure multer for memory storage with multiple files
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_FILE_MB || 20) * 1024 * 1024,
    files: 10, // Maximum 10 files per upload
  },
});

// Configure S3 client for Cloudflare R2
const s3Client = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

// Initialize file merger
const fileMerger = new FileMerger();

// ---------------------------------------------------------------------------
// Upload safety helpers
// ---------------------------------------------------------------------------
const IMAGE_MIME_EXT = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};
const DOCUMENT_MIME_EXT = {
  ...IMAGE_MIME_EXT,
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

/** Raster images only — SVG can carry script and is rejected. */
function isAllowedImage(file) {
  return Boolean(file && IMAGE_MIME_EXT[String(file.mimetype).toLowerCase()]);
}

function isAllowedDocument(file) {
  return Boolean(file && DOCUMENT_MIME_EXT[String(file.mimetype).toLowerCase()]);
}

/** Extension derived from the validated MIME type, never trusted from the filename. */
function safeExtension(file) {
  const mapped = DOCUMENT_MIME_EXT[String(file?.mimetype || "").toLowerCase()];
  if (mapped) return mapped;
  const raw = String(file?.originalname || "").split(".").pop().toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(raw) ? raw : "bin";
}

/** Make a client-supplied value safe to use as one object-key path segment. */
function safeSegment(value, fallback = "unassigned") {
  const cleaned = String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

function tenantKeyPrefix(req) {
  return safeSegment(req.hospitalId, "unscoped");
}

function errorDetails(error) {
  return process.env.NODE_ENV === "production" ? undefined : error?.message;
}

const REPORT_EXTRACT_OPENAI_MODEL =
  process.env.OPENAI_REPORT_MODEL || "gpt-6-luna";
const REPORT_EXTRACT_GEMINI_MODEL =
  process.env.GEMINI_REPORT_MODEL || "gemini-3.1-flash-lite";

// Test endpoint to verify the route is working

// Handle signature upload
router.post("/signature", upload.single("signature"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No signature file uploaded" });
    }

    const { employeeId } = req.body;
    if (!employeeId) {
      return res.status(400).json({ error: "Employee ID is required" });
    }

    // Validate file type
    if (!isAllowedImage(req.file)) {
      return res
        .status(400)
        .json({ error: "Only image files are allowed for signatures" });
    }

    // Validate file size (max 5MB)
    if (req.file.size > 5 * 1024 * 1024) {
      return res
        .status(400)
        .json({ error: "Signature file size should be less than 5MB" });
    }

    // Generate a unique filename for the signature
    const fileExtension = safeExtension(req.file);
    const fileName = `${
      tenantKeyPrefix(req)
    }/signatures/${safeSegment(employeeId)}/${uuidv4()}.${fileExtension}`;

    // Upload to R2
    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fileName,
      Body: req.file.buffer,
      ContentType: req.file.mimetype,
    });

    await s3Client.send(command);

    // Generate the public URL
    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

    res.json({
      success: true,
      fileUrl,
      message: "Signature uploaded successfully",
      fileInfo: {
        originalName: req.file.originalname,
        size: req.file.size,
        mimeType: req.file.mimetype,
      },
    });
  } catch (error) {
    console.error("Error uploading signature:", error);
    res.status(500).json({
      error: "Failed to upload signature",
      details: errorDetails(error),
    });
  }
});

// Handle employee photo upload
router.post("/photo", upload.single("photo"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No photo file uploaded" });
    }

    const { employeeId } = req.body;
    if (!employeeId) {
      return res.status(400).json({ error: "Employee ID is required" });
    }

    if (!isAllowedImage(req.file)) {
      return res
        .status(400)
        .json({ error: "Only image files are allowed for photos" });
    }

    if (req.file.size > 5 * 1024 * 1024) {
      return res
        .status(400)
        .json({ error: "Photo file size should be less than 5MB" });
    }

    const fileExtension = safeExtension(req.file);
    const fileName = `${
      tenantKeyPrefix(req)
    }/employees/${safeSegment(employeeId)}/${uuidv4()}.${fileExtension}`;

    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fileName,
      Body: req.file.buffer,
      ContentType: req.file.mimetype,
    });

    await s3Client.send(command);

    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

    res.json({
      success: true,
      fileUrl,
      message: "Employee photo uploaded successfully",
      fileInfo: {
        originalName: req.file.originalname,
        size: req.file.size,
        mimeType: req.file.mimetype,
      },
    });
  } catch (error) {
    console.error("Error uploading employee photo:", error);
    res.status(500).json({
      error: "Failed to upload photo",
      details: errorDetails(error),
    });
  }
});

// Handle hospital logo upload (Admin / SuperAdmin)
router.post("/hospital-logo", upload.single("logo"), async (req, res) => {
  try {
    if (!req.hospitalId) {
      return res.status(400).json({ error: "Hospital ID is required" });
    }

    if (req.user) {
      const { normalizeRole } = require("../config/rolePermissions");
      const role = normalizeRole(req.user.type);
      if (role !== "SuperAdmin" && role !== "Admin") {
        return res.status(403).json({
          error: "Only Admin or Super Admin can upload the hospital logo",
        });
      }
    } else if (!req.isAdmin) {
      return res.status(403).json({ error: "Unauthorized" });
    }

    if (!req.file) {
      return res.status(400).json({ error: "No logo file uploaded" });
    }

    if (!isAllowedImage(req.file)) {
      return res
        .status(400)
        .json({ error: "Only image files are allowed for the hospital logo" });
    }

    if (req.file.size > 5 * 1024 * 1024) {
      return res
        .status(400)
        .json({ error: "Logo file size should be less than 5MB" });
    }

    const fileExtension = safeExtension(req.file);
    const fileName = `${
      tenantKeyPrefix(req)
    }/branding/logo/${uuidv4()}.${fileExtension}`;

    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fileName,
      Body: req.file.buffer,
      ContentType: req.file.mimetype,
    });

    await s3Client.send(command);

    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

    res.json({
      success: true,
      fileUrl,
      message: "Hospital logo uploaded successfully",
      fileInfo: {
        originalName: req.file.originalname,
        size: req.file.size,
        mimeType: req.file.mimetype,
      },
    });
  } catch (error) {
    console.error("Error uploading hospital logo:", error);
    res.status(500).json({
      error: "Failed to upload hospital logo",
      details: errorDetails(error),
    });
  }
});

// Handle stamp upload
router.post("/stamp", upload.single("stamp"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No stamp file uploaded" });
    }

    const { name, description, department, category, createdBy } = req.body;
    if (!name || !department || !category || !createdBy) {
      return res.status(400).json({
        error: "Missing required fields: name, department, category, createdBy",
      });
    }

    // Validate file type
    if (!isAllowedImage(req.file)) {
      return res
        .status(400)
        .json({ error: "Only image files are allowed for stamps" });
    }

    // Validate file size (max 10MB)
    if (req.file.size > 10 * 1024 * 1024) {
      return res
        .status(400)
        .json({ error: "Stamp file size should be less than 10MB" });
    }

    // Generate a unique filename for the stamp
    const fileExtension = safeExtension(req.file);
    const fileName = `${
      tenantKeyPrefix(req)
    }/stamps/${safeSegment(department)}/${safeSegment(category)}/${uuidv4()}.${fileExtension}`;

    // Upload to R2
    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fileName,
      Body: req.file.buffer,
      ContentType: req.file.mimetype,
    });

    await s3Client.send(command);

    // Generate the public URL
    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

    res.json({
      success: true,
      fileUrl,
      message: "Stamp uploaded successfully",
      fileInfo: {
        originalName: req.file.originalname,
        size: req.file.size,
        mimeType: req.file.mimetype,
        name,
        description,
        department,
        category,
        createdBy,
      },
    });
  } catch (error) {
    console.error("Error uploading stamp:", error);
    res.status(500).json({
      error: "Failed to upload stamp",
      details: errorDetails(error),
    });
  }
});

// Handle multiple file upload and merge
router.post(
  ["/upload-report", "/report"],
  upload.array("files", 10),
  async (req, res) => {
    try {
      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ error: "No files uploaded" });
      }

      const { receiptId, testId } = req.body;
      if (!receiptId || !testId) {
        return res.status(400).json({ error: "Missing receiptId or testId" });
      }

      console.log(
        `Processing ${req.files.length} files for receipt ${receiptId}, test ${testId}`
      );

      // Validate files
      const validFiles = fileMerger.validateFiles(req.files);
      console.log("Valid files:", fileMerger.getFileInfo(validFiles));

      // Merge files into single PDF
      console.log("Starting file merge process...");
      const mergedPdfBuffer = await fileMerger.mergeFilesToPdf(validFiles);
      console.log(
        "Files merged successfully, PDF size:",
        mergedPdfBuffer.length,
        "bytes"
      );

      // Generate a unique filename for the merged PDF
      const hospitalKey =
        tenantKeyPrefix(req);
      const fileName = `${hospitalKey}/${safeSegment(receiptId)}/${safeSegment(testId)}/merged_${uuidv4()}.pdf`;

    // Upload merged PDF to R2
    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fileName,
      Body: mergedPdfBuffer,
      ContentType: "application/pdf",
    });

    await s3Client.send(command);
    console.log("Merged PDF uploaded to R2 successfully");

    // Generate the public URL
    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

    // Extract full clinical content from the uploaded report via AI (OpenAI GPT-6 Luna / Gemini)
    let textReport = "";
    let impression = "";
    let modality = "";
    try {
      if (mergedPdfBuffer && mergedPdfBuffer.length > 0) {
        const extracted = await extractClinicalReportWithAi({
          buffer: mergedPdfBuffer,
          originalname: `${receiptId}_${testId}.pdf`,
          mimetype: "application/pdf",
        });
        textReport = extracted.textReport || "";
        impression = extracted.impression || "";
        modality = extracted.modality || "";
      }
    } catch (ocrErr) {
      console.warn(
        "AI report extraction error (non-fatal, file still uploaded):",
        ocrErr.message
      );
    }

    res.json({
      success: true,
      fileUrl,
      textReport,
      reportContent: textReport,
      impression,
      modality,
      message: `Successfully merged ${validFiles.length} files into single PDF`,
      fileInfo: {
        originalFiles: fileMerger.getFileInfo(validFiles),
        mergedPdfSize: mergedPdfBuffer.length,
        totalPages: await getPdfPageCount(mergedPdfBuffer),
      },
    });
  } catch (error) {
    console.error("Error processing file upload:", error);
    res.status(500).json({
      error: "Failed to process files",
      details: errorDetails(error),
    });
  }
});

/** Unbilled outside / old report for IPD chart (not a diagnostics receipt). */
router.post("/outside-report", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    if (!isAllowedDocument(req.file)) {
      return res.status(400).json({ error: "Unsupported file type" });
    }
    const hospitalKey =
      tenantKeyPrefix(req);
    const admissionId = safeSegment(req.body?.admissionId);
    const rawExt = String(req.file.originalname || "")
      .split(".")
      .pop()
      .toLowerCase();
    const ext =
      req.file.mimetype === "application/pdf" || rawExt === "pdf"
        ? "pdf"
        : ["jpg", "jpeg", "png", "webp"].includes(rawExt)
          ? rawExt
          : "bin";
    const fileName = `${hospitalKey}/outside-reports/${admissionId}/${uuidv4()}.${ext}`;
    await s3Client.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: fileName,
        Body: req.file.buffer,
        ContentType: req.file.mimetype || "application/pdf",
      }),
    );
    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;
    // Return as soon as the file is stored. Reading the PDF with AI here
    // holds the request open until the proxy drops it, which the browser
    // reports as a CORS failure. Discharge summary preparation reads the file.
    res.json({
      success: true,
      fileUrl,
      textReport: "",
      reportContent: "",
      impression: "",
      fileName: req.file.originalname,
    });
  } catch (error) {
    console.error("Error uploading outside report:", error);
    res.status(500).json({
      error: "Failed to upload outside report",
      details: errorDetails(error),
    });
  }
});

/**
 * Clinical report text extraction engine.
 * Primary: OpenAI GPT-6 Luna
 * Fallback: Google Gemini 3.1 Flash-Lite
 */
const OUTSIDE_REPORTS_PROMPT = `You are a clinical OCR specialist for an Indian hospital discharge summary.
Read the attached outside document. It may contain several laboratory panels and imaging studies.

Do NOT extract patient identity. Omit name, age, sex, UMR, IP number, address, phone, attendant, referring doctor, and hospital header. Those details are already on the discharge summary.

Split every distinct test or study into its own item. Do not use the file name.
- Laboratory panel (CBC, LFT, RFT, urine, culture, or any value table): kind "lab". "name" is the panel name printed on the report. "date" is the collection or report date printed on that panel, as DD MMM YYYY. "parameters" lists each result: name, value, unit, referenceRange. Leave impression empty.
- Imaging or narrative study: kind "imaging". "name" is the study name printed on the report. "date" is the study date printed on that report, as DD MMM YYYY. "impression" is only the IMPRESSION / CONCLUSION / OPINION. Do not copy technique or full findings. Leave parameters empty.

Return valid JSON:
{
  "reports": [
    {
      "kind": "lab",
      "name": "Complete Blood Count",
      "date": "12 Mar 2026",
      "parameters": [
        { "name": "Haemoglobin", "value": "11.2", "unit": "g/dL", "referenceRange": "12-15" }
      ],
      "impression": ""
    },
    {
      "kind": "imaging",
      "name": "Chest X-Ray",
      "date": "12 Mar 2026",
      "parameters": [],
      "impression": "No acute cardiopulmonary abnormality."
    }
  ]
}`;

function normalizeOutsideReports(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const parameters = (Array.isArray(item?.parameters) ? item.parameters : [])
        .map((param) => ({
          name: String(param?.name || "").trim(),
          value: String(param?.value ?? param?.result ?? "").trim(),
          unit: String(param?.unit || "").trim(),
          referenceRange: String(
            param?.referenceRange || param?.range || "",
          ).trim(),
        }))
        .filter((param) => param.name && param.value);
      const wantsLab =
        String(item?.kind || "").toLowerCase() === "lab" || parameters.length > 0;
      const kind = wantsLab && parameters.length ? "lab" : "imaging";
      return {
        kind,
        name: String(item?.name || "").trim(),
        date: String(item?.date || "").trim(),
        parameters: kind === "lab" ? parameters : [],
        impression:
          kind === "imaging" ? String(item?.impression || "").trim() : "",
      };
    })
    .filter(
      (report) =>
        report.name &&
        (report.kind === "lab"
          ? report.parameters.length > 0
          : report.impression),
    );
}

async function extractClinicalReportWithAi({ buffer, originalname, mimetype, mode }) {
  if (!buffer || buffer.length === 0) {
    return mode === "outside"
      ? { reports: [] }
      : { textReport: "", impression: "", modality: "" };
  }
  const outside = mode === "outside";

  const prompt = outside
    ? OUTSIDE_REPORTS_PROMPT
    : `You are a clinical OCR and diagnostic data extraction specialist for an Indian hospital EMR.
Carefully read the attached diagnostic/radiology/laboratory / outside department report document (PDF or image).

Extract:
1) The FULL report text with clear section structure when present.
2) A SEPARATE, accurate clinical IMPRESSION — this is critical for the discharge summary.

IMPRESSION rules (field "impression"):
- Use ONLY the document's IMPRESSION / CONCLUSION / OPINION / DIAGNOSIS summary.
- 1–4 short clinical sentences (or the source numbered list).
- Do NOT copy TECHNIQUE, FINDINGS, measurements, protocols, or reformats into "impression".
- If the document has no impression section, write a concise impression from the findings — still do not paste the full findings.

Return valid JSON with this exact shape:
{
  "fullReportText": "Complete formatted report text with clear sections (e.g. CLINICAL INDICATION, TECHNIQUE, OBSERVATIONS/FINDINGS, IMPRESSION/CONCLUSION)",
  "impression": "Concluding clinical impression only (1-4 sentences) — never technique or full findings",
  "modality": "Modality or investigation name (e.g., Ultrasound Abdomen, Chest X-Ray, CT Brain, MRI Lumbar Spine, etc.)"
}`;

  // 1. Primary: OpenAI GPT-6 Luna
  if (process.env.OPENAI_API_KEY) {
    let fileId = null;
    try {
      console.log(
        `[AI Extract] Calling OpenAI ${REPORT_EXTRACT_OPENAI_MODEL} for ${originalname || "document.pdf"} (${buffer.length} bytes)...`
      );
      const axios = require("axios");
      const FormData = require("form-data");

      const form = new FormData();
      form.append("file", buffer, {
        filename: originalname || "document.pdf",
        contentType: mimetype || "application/pdf",
      });
      form.append("purpose", "user_data");

      const uploadRes = await axios.post("https://api.openai.com/v1/files", form, {
        headers: {
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
          ...form.getHeaders(),
        },
        timeout: 45000,
      });

      fileId = uploadRes.data?.id;
      console.log(`[AI Extract] Uploaded file to OpenAI with id: ${fileId}`);

      const chatRes = await axios.post(
        "https://api.openai.com/v1/chat/completions",
        {
          model: REPORT_EXTRACT_OPENAI_MODEL,
          reasoning_effort: "none",
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "file", file: { file_id: fileId } },
              ],
            },
          ],
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            "Content-Type": "application/json",
          },
          timeout: 90000,
        }
      );

      const rawJson = chatRes.data?.choices?.[0]?.message?.content || "";
      if (rawJson) {
        const parsed = JSON.parse(rawJson);
        console.log(
          `[AI Extract] ${REPORT_EXTRACT_OPENAI_MODEL} extraction successful (${parsed.fullReportText?.length || 0} chars)`
        );
        if (outside) {
          return {
            reports: normalizeOutsideReports(parsed.reports),
            modelUsed: REPORT_EXTRACT_OPENAI_MODEL,
          };
        }
        return {
          textReport: parsed.fullReportText || "",
          impression: parsed.impression || "",
          modality: parsed.modality || "",
          modelUsed: REPORT_EXTRACT_OPENAI_MODEL,
        };
      }
    } catch (openAiErr) {
      console.warn(
        `[AI Extract] OpenAI ${REPORT_EXTRACT_OPENAI_MODEL} error:`,
        openAiErr.response?.data || openAiErr.message
      );
    } finally {
      if (fileId) {
        try {
          const axios = require("axios");
          await axios.delete(`https://api.openai.com/v1/files/${fileId}`, {
            headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
          });
          console.log(`[AI Extract] Cleaned up temporary OpenAI file: ${fileId}`);
        } catch (delErr) {
          console.warn(`[AI Extract] Failed to clean up OpenAI file ${fileId}:`, delErr.message);
        }
      }
    }
  }

  // 2. Fallback: Google Gemini 3.1 Flash-Lite
  if (process.env.GEMINI_API_KEY) {
    try {
      console.log(`[AI Extract] Using ${REPORT_EXTRACT_GEMINI_MODEL}...`);
      const { GoogleGenAI } = require("@google/genai");
      const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const base64Doc = buffer.toString("base64");

      const aiResponse = await client.models.generateContent({
        model: REPORT_EXTRACT_GEMINI_MODEL,
        config: {
          responseMimeType: "application/json",
          temperature: 0.1,
        },
        contents: [
          {
            role: "user",
            parts: [
              {
                inlineData: {
                  mimeType: mimetype === "application/pdf" ? "application/pdf" : mimetype,
                  data: base64Doc,
                },
              },
              {
                text: prompt,
              },
            ],
          },
        ],
      });

      const rawAiText = aiResponse?.text || "";
      if (rawAiText) {
        const parsedAi = JSON.parse(rawAiText);
        console.log(
          `[AI Extract] Gemini extraction successful (${parsedAi.fullReportText?.length || 0} chars)`
        );
        if (outside) {
          return {
            reports: normalizeOutsideReports(parsedAi.reports),
            modelUsed: REPORT_EXTRACT_GEMINI_MODEL,
          };
        }
        return {
          textReport: parsedAi.fullReportText || "",
          impression: parsedAi.impression || "",
          modality: parsedAi.modality || "",
          modelUsed: REPORT_EXTRACT_GEMINI_MODEL,
        };
      }
    } catch (geminiErr) {
      console.error("[AI Extract] Gemini fallback failed:", geminiErr.message);
    }
  }

  return outside
    ? { reports: [], modelUsed: "" }
    : { textReport: "", impression: "", modality: "" };
}

/**
 * Derive a short IMPRESSION from existing report text (no file upload).
 * Used when typed / OCR reports have no clear IMPRESSION section — result
 * is saved on the receipt item and shown in the discharge summary.
 */
async function extractImpressionFromTextWithAi(textReport) {
  const text = String(textReport || "").trim();
  if (!text) return { impression: "" };

  const prompt = `You are a clinical documentation assistant for an Indian hospital EMR.
Read the diagnostic / radiology / laboratory report text below.
Return ONLY the concluding clinical IMPRESSION (or CONCLUSION / diagnosis summary).

Rules:
- 1 to 4 short clinical sentences (or a numbered list if the source uses one).
- Do NOT include TECHNIQUE, FINDINGS, measurements tables, or recommendations unless they are the impression itself.
- If the source already has an IMPRESSION / CONCLUSION section, quote that section faithfully (cleaned).
- If there is no impression section, write a concise impression from the findings.
- Return valid JSON: { "impression": "..." }

REPORT TEXT:
${text.slice(0, 12000)}`;

  if (process.env.OPENAI_API_KEY) {
    try {
      const axios = require("axios");
      const chatRes = await axios.post(
        "https://api.openai.com/v1/chat/completions",
        {
          model: REPORT_EXTRACT_OPENAI_MODEL,
          reasoning_effort: "none",
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            "Content-Type": "application/json",
          },
          timeout: 60000,
        },
      );
      const rawJson = chatRes.data?.choices?.[0]?.message?.content || "";
      if (rawJson) {
        const parsed = JSON.parse(rawJson);
        return {
          impression: String(parsed.impression || "").trim(),
          modelUsed: REPORT_EXTRACT_OPENAI_MODEL,
        };
      }
    } catch (err) {
      console.warn(
        "[AI Impression] OpenAI error:",
        err.response?.data || err.message,
      );
    }
  }

  if (process.env.GEMINI_API_KEY) {
    try {
      const { GoogleGenAI } = require("@google/genai");
      const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const aiResponse = await client.models.generateContent({
        model: REPORT_EXTRACT_GEMINI_MODEL,
        config: {
          responseMimeType: "application/json",
          temperature: 0.1,
        },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
      });
      const rawAiText = aiResponse?.text || "";
      if (rawAiText) {
        const parsedAi = JSON.parse(rawAiText);
        return {
          impression: String(parsedAi.impression || "").trim(),
          modelUsed: REPORT_EXTRACT_GEMINI_MODEL,
        };
      }
    } catch (err) {
      console.warn("[AI Impression] Gemini error:", err.message);
    }
  }

  return { impression: "" };
}

function isAllowedReportFileUrl(raw, req) {
  try {
    const parsed = new URL(String(raw || ""));
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const allowed = String(process.env.R2_PUBLIC_URL || "").trim();
    if (!allowed) return false;
    const base = new URL(allowed);
    if (parsed.host !== base.host || parsed.username || parsed.password) return false;
    // Staff may only process files stored under their own hospital prefix.
    if (req && !req.isAdmin) {
      const basePath = base.pathname.replace(/\/+$/, "");
      const prefix = `${basePath}/${tenantKeyPrefix(req)}/`;
      if (!req.hospitalId || !decodeURIComponent(parsed.pathname).startsWith(prefix)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

router.post("/extract-impression-from-file", async (req, res) => {
  try {
    const fileUrl = String(req.body?.fileUrl || req.body?.url || "").trim();
    if (!fileUrl || !isAllowedReportFileUrl(fileUrl, req)) {
      return res.status(400).json({ error: "A stored report file URL is required" });
    }
    const fileRes = await fetch(fileUrl, { redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!fileRes.ok) {
      return res.status(502).json({ error: "Could not read the report file" });
    }
    const buffer = Buffer.from(await fileRes.arrayBuffer());
    if (!buffer.length || buffer.length > 25 * 1024 * 1024) {
      return res.status(400).json({ error: "Report file is empty or too large" });
    }
    const contentType = fileRes.headers.get("content-type") || "application/pdf";
    const extracted = await extractClinicalReportWithAi({
      buffer,
      originalname: fileUrl.split("/").pop() || "report.pdf",
      mimetype: contentType.split(";")[0],
    });
    res.json({
      success: true,
      impression: extracted.impression || "",
      textReport: extracted.textReport || "",
      modelUsed: extracted.modelUsed || "unknown",
    });
  } catch (error) {
    console.error("Error extracting impression from file:", error);
    res.status(500).json({
      error: "Failed to read the report file",
      details: errorDetails(error),
    });
  }
});

router.post("/extract-outside-reports-from-file", async (req, res) => {
  try {
    const fileUrl = String(req.body?.fileUrl || req.body?.url || "").trim();
    if (!fileUrl || !isAllowedReportFileUrl(fileUrl, req)) {
      return res.status(400).json({ error: "A stored report file URL is required" });
    }
    const fileRes = await fetch(fileUrl, { redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!fileRes.ok) {
      return res.status(502).json({ error: "Could not read the report file" });
    }
    const buffer = Buffer.from(await fileRes.arrayBuffer());
    if (!buffer.length || buffer.length > 25 * 1024 * 1024) {
      return res.status(400).json({ error: "Report file is empty or too large" });
    }
    const contentType = fileRes.headers.get("content-type") || "application/pdf";
    const extracted = await extractClinicalReportWithAi({
      buffer,
      originalname: fileUrl.split("/").pop() || "report.pdf",
      mimetype: contentType.split(";")[0],
      mode: "outside",
    });
    res.json({
      success: true,
      reports: extracted.reports || [],
      modelUsed: extracted.modelUsed || "unknown",
    });
  } catch (error) {
    console.error("Error extracting outside reports from file:", error);
    res.status(500).json({
      error: "Failed to read the outside report",
      details: errorDetails(error),
    });
  }
});

router.post("/extract-impression", async (req, res) => {
  try {
    const text = String(req.body?.textReport || req.body?.text || "").trim();
    if (!text) {
      return res.status(400).json({ error: "textReport is required" });
    }
    const extracted = await extractImpressionFromTextWithAi(text);
    res.json({
      success: true,
      impression: extracted.impression || "",
      modelUsed: extracted.modelUsed || "unknown",
    });
  } catch (error) {
    console.error("Error extracting impression from text:", error);
    res.status(500).json({
      error: "Failed to extract impression",
      details: errorDetails(error),
    });
  }
});

// Read a lab report photo / PDF into form values. Nothing is stored.
router.post("/scan-lab-report", upload.single("file"), async (req, res) => {
  try {
    const mimeType = String(req.file?.mimetype || "").toLowerCase();
    if (!req.file || !(isAllowedImage(req.file) || mimeType === "application/pdf")) {
      return res.status(400).json({ error: "Choose a photo or a PDF of the report" });
    }
    const kind = req.body?.kind === "culture" ? "culture" : "parameters";
    let parameters = [];
    if (kind === "parameters") {
      try {
        parameters = JSON.parse(req.body?.parameters || "[]");
      } catch {
        parameters = [];
      }
      parameters = (Array.isArray(parameters) ? parameters : [])
        .slice(0, 150)
        .map((p) => ({
          key: String(p?.key ?? "").slice(0, 120),
          name: String(p?.name ?? "").slice(0, 120),
          unit: String(p?.unit ?? "").slice(0, 40),
        }))
        .filter((p) => p.key && p.name);
      if (!parameters.length) {
        return res.status(400).json({ error: "This test has no parameters to fill" });
      }
    }
    const result = await scanLabReport({
      buffer: req.file.buffer,
      mimeType,
      kind,
      testName: String(req.body?.testName || "").slice(0, 120),
      parameters,
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error("Lab report scan failed:", error.message);
    return res.status(502).json({
      error: "Could not read the report. Try a clearer photo, or type the result.",
      details: errorDetails(error),
    });
  }
});

// Extract text from uploaded single PDF (without saving to cloud)
router.post(
  ["/extract-text", "/extract-report-text"],
  upload.single("file"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No PDF file uploaded" });
      }

      console.log(
        `Extracting text from single PDF with AI: ${req.file.originalname} (${req.file.size} bytes)`
      );

      const extracted = await extractClinicalReportWithAi({
        buffer: req.file.buffer,
        originalname: req.file.originalname,
        mimetype: req.file.mimetype,
      });

      res.json({
        success: true,
        textReport: extracted.textReport || "",
        reportContent: extracted.textReport || "",
        impression: extracted.impression || "",
        modality: extracted.modality || "",
        modelUsed: extracted.modelUsed || "unknown",
        fileName: req.file.originalname,
        fileSize: req.file.size,
      });
    } catch (error) {
      console.error("Error extracting text from file:", error);
      res.status(500).json({
        error: "Failed to extract text from document",
        details: errorDetails(error),
      });
    }
  }
);

// Delete uploaded report file from Cloudflare R2
router.post("/delete-file", async (req, res) => {
  try {
    const { fileUrl } = req.body;
    if (!fileUrl) {
      return res.status(400).json({ error: "fileUrl is required" });
    }

    const { DeleteObjectCommand } = require("@aws-sdk/client-s3");
    const publicUrl = process.env.R2_PUBLIC_URL || "";
    let key = fileUrl;
    if (publicUrl && fileUrl.startsWith(publicUrl)) {
      key = fileUrl.slice(publicUrl.length).replace(/^\/+/, "");
    } else {
      try {
        const parsed = new URL(fileUrl, "http://dummy");
        key = parsed.pathname.replace(/^\/+/, "");
      } catch {
        key = fileUrl.replace(/^https?:\/\/[^\/]+\//, "");
      }
    }

    key = decodeURIComponent(String(key)).replace(/^\/+/, "");
    if (!key || key.includes("..") || key.includes("\\")) {
      return res.status(400).json({ error: "Invalid file reference" });
    }
    // Staff may only delete objects stored under their own hospital prefix.
    if (!req.isAdmin) {
      const prefix = `${tenantKeyPrefix(req)}/`;
      if (!req.hospitalId || !key.startsWith(prefix)) {
        return res.status(403).json({ error: "You cannot delete this file" });
      }
    }
    const command = new DeleteObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
    });

    await s3Client.send(command);

    res.json({
      success: true,
      message: "File deleted successfully from storage",
      deletedKey: key,
    });
  } catch (error) {
    console.error("Error deleting file from R2:", error);
    res.status(500).json({
      error: "Failed to delete file",
      details: errorDetails(error),
    });
  }
});

// Helper function to get PDF page count
async function getPdfPageCount(pdfBuffer) {
  try {
    const { PDFDocument } = require("pdf-lib");
    const pdfDoc = await PDFDocument.load(pdfBuffer);
    return pdfDoc.getPageCount();
  } catch (error) {
    console.error("Error getting PDF page count:", error);
    return 0;
  }
}

// Handle single file upload (backward compatibility)
router.post("/upload-single", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    if (!isAllowedDocument(req.file)) {
      return res.status(400).json({ error: "Unsupported file type" });
    }

    const { receiptId, testId } = req.body;
    if (!receiptId || !testId) {
      return res.status(400).json({ error: "Missing receiptId or testId" });
    }

    // Generate a unique filename
    const fileExtension = safeExtension(req.file);
    const fileName = `${
      tenantKeyPrefix(req)
    }/${safeSegment(receiptId)}/${safeSegment(testId)}/${uuidv4()}.${fileExtension}`;

    // Upload to R2
    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: fileName,
      Body: req.file.buffer,
      ContentType: req.file.mimetype,
    });

    await s3Client.send(command);

    // Generate the public URL
    const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

    res.json({
      success: true,
      fileUrl,
      message: "File uploaded successfully",
    });
  } catch (error) {
    console.error("Error uploading file:", error);
    res.status(500).json({
      error: "Failed to upload file",
      details: errorDetails(error),
    });
  }
});

// Handle consent PDF upload
router.post(
  "/upload-consent",
  upload.single("consentFile"),
  async (req, res) => {
    try {
      console.log("Consent upload request received");
      console.log("Request body:", req.body);
      console.log("Request file:", req.file ? "File present" : "No file");

      if (!req.file) {
        console.log("No file uploaded");
        return res.status(400).json({ error: "No file uploaded" });
      }

      const { patientId, consentType, consentId } = req.body;
      if (!patientId || !consentType) {
        return res
          .status(400)
          .json({ error: "Missing patientId or consentType" });
      }

      // Validate file type
      if (req.file.mimetype !== "application/pdf") {
        return res.status(400).json({ error: "Only PDF files are allowed" });
      }

      // Generate a unique filename for consent
      const fileName = `${
        tenantKeyPrefix(req)
      }/consents/${safeSegment(patientId)}/${safeSegment(consentType)}_${safeSegment(consentId, uuidv4())}.pdf`;

      // Upload to R2
      const command = new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: fileName,
        Body: req.file.buffer,
        ContentType: "application/pdf",
      });

      await s3Client.send(command);

      // Generate the public URL
      const fileUrl = `${process.env.R2_PUBLIC_URL}/${fileName}`;

      res.json({
        success: true,
        fileUrl,
        fileName,
        message: "Consent PDF uploaded successfully",
        consentData: {
          patientId,
          consentType,
          consentId: consentId || uuidv4(),
          fileUrl,
          fileName,
          uploadedAt: new Date().toISOString(),
          fileSize: req.file.size,
        },
      });
    } catch (error) {
      console.error("Error uploading consent file:", error);
      console.error("Error stack:", error.stack);
      res.status(500).json({
        error: "Failed to upload consent file",
        details: errorDetails(error),
      });
    }
  }
);

module.exports = router;
