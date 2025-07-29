const express = require('express');
const router = express.Router();
const pool = require('../database/db'); // Assuming this correctly points to your PostgreSQL connection pool
const auth = require('../middlewares/auth'); // Middleware for authentication

// --- Cloudinary Configuration for Image Uploads ---
// Ensure these environment variables are set in your .env file
const cloudinary = require('cloudinary').v2;
if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config(); // Load .env for local development
}
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

// Multer setup for memory storage (for Cloudinary upload)
const multer = require('multer');
const upload = multer({
    storage: multer.memoryStorage(), // Store file in memory as a Buffer
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB file size limit
});

// Helper function to upload image to Cloudinary for exam questions
const uploadQuestionImageToCloudinary = (fileBuffer, mimeType) => {
    return new Promise((resolve, reject) => {
        // Use a specific folder for exam question images
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: "exam_questions", resource_type: "image" },
            (error, result) => {
                if (error) reject(error);
                else resolve(result.secure_url);
            }
        );
        uploadStream.end(fileBuffer);
    });
};

// Middleware to ensure only admins or teachers can access certain routes
const isAdminOrTeacher = (req, res, next) => {
  if (!req.user || (!req.user.is_admin && req.user.role !== 'teacher')) {
    return res.status(403).json({ error: "Access denied. Admin or Teacher privileges required." });
  }
  next();
};

/**
 * Helper function to get full exam details, ensuring a consistent data structure.
 * This function is used by multiple routes to retrieve an exam along with its sections and questions.
 * It now prioritizes the 'sections' JSONB column in the 'exams' table for exam structure,
 * falling back to joining 'exam_sections' and 'questions' tables if the JSONB column is empty.
 *
 * @param {number} examId - The ID of the exam to fetch.
 * @returns {Promise<object|null>} A promise that resolves to the exam object, or null if not found.
 */
async function getExamWithSectionsAndQuestions(examId) {
  try {
    // Select all relevant fields from the exams table, including the JSONB 'sections' column,
    // and join with subjects and class_levels for descriptive names.
    const examResult = await pool.query(
      `SELECT e.*, s.name as subject_name, cl.level_name as class_level_name
       FROM exams e
       LEFT JOIN subjects s ON e.subject_id = s.subject_id
       LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
       WHERE e.exam_id = $1`,
      [examId]
    );

    if (examResult.rows.length === 0) {
      return null; // Exam not found
    }
    const examData = examResult.rows[0];

    // If sections are already stored as JSONB in the 'exams' table, use them directly.
    // This is the preferred method for storing exam structure.
    if (examData.sections && examData.sections.length > 0) {
      return examData;
    } else {
      // Fallback: If 'sections' JSONB is empty or null, fetch from exam_sections and questions tables.
      // This supports older data structures or when the JSONB column isn't used.
      const sectionsResult = await pool.query(
        `SELECT section_id, section_name, section_instructions, section_order
         FROM exam_sections WHERE exam_id = $1 ORDER BY section_order ASC`,
        [examId]
      );

      const sections = [];
      for (const sectionRow of sectionsResult.rows) {
        // Fetch questions for each section, ordered by question_id for consistency
        const questionsResult = await pool.query(
          `SELECT question_id, question_text, question_type, options, correct_answer, marks, explanation, media_url, media_type
           FROM questions WHERE section_id = $1 ORDER BY question_id ASC`,
          [sectionRow.section_id]
        );
        sections.push({
          ...sectionRow,
          questions: questionsResult.rows,
        });
      }
      return { ...examData, sections };
    }
  } catch (error) {
    console.error("Error fetching exam with sections and questions:", error);
    throw error; // Re-throw to be handled by the calling route
  }
}

// Export the helper function so it can be used by other modules (e.g., examResults.js)
exports.getExamWithSectionsAndQuestions = getExamWithSectionsAndQuestions;

// --- Exam Management Routes ---

// IMPORTANT: Place more specific routes BEFORE general ones like /:id

/**
 * @route GET /api/exams/config/subjects
 * @description Fetch all subjects, optionally filtered by class level.
 * @access Authenticated
 * @queryParam {number} class_level_id - Optional: filter subjects by class level.
 */
router.get("/config/subjects", auth, async (req, res) => {
    try {
        const { class_level_id } = req.query;
        let query = `SELECT * FROM subjects`;
        const params = [];
        if (class_level_id) {
            query += ` WHERE class_level_id = $1`;
            params.push(class_level_id);
        }
        query += ` ORDER BY name ASC`; // Order for consistent display
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (error) {
        console.error("Error fetching subjects config:", error);
        res.status(500).json({ error: "Failed to fetch subjects config." });
    }
});

/**
 * @route GET /api/exams/config/class-levels
 * @description Fetch all class levels.
 * @access Authenticated
 */
router.get("/config/class-levels", auth, async (req, res) => {
    try {
        const result = await pool.query(`SELECT * FROM class_levels ORDER BY level_name ASC`); // Order for consistent display
        res.json(result.rows);
    } catch (error) {
        console.error("Error fetching class levels config:", error);
        res.status(500).json({ error: "Failed to fetch class levels config." });
    }
});

/**
 * @route GET /api/exams/teacher-stats
 * @description Get statistics for exams created by the authenticated teacher.
 * @access Teacher, Admin (admin can view all teacher stats if needed, but this is teacher-specific)
 */
router.get('/teacher-stats', auth, isAdminOrTeacher, async (req, res) => {
    const teacherId = req.user.id; // The ID of the logged-in teacher

    try {
        // Total exams created by this teacher
        const totalExamsResult = await pool.query(
            `SELECT COUNT(*) FROM exams WHERE created_by = $1`,
            [teacherId]
        );
        const totalExams = parseInt(totalExamsResult.rows[0].count);

        // Total students who have taken exams created by this teacher
        // Join exams created by the teacher with exam_results
        const totalStudentsTakenResult = await pool.query(
            `SELECT COUNT(DISTINCT er.student_id)
             FROM exam_results er
             JOIN exams e ON er.exam_id = e.exam_id
             WHERE e.created_by = $1`,
            [teacherId]
        );
        const totalStudentsTaken = parseInt(totalStudentsTakenResult.rows[0].count);

        // Total submissions for exams created by this teacher
        const totalSubmissionsResult = await pool.query(
            `SELECT COUNT(*)
             FROM exam_results er
             JOIN exams e ON er.exam_id = e.exam_id
             WHERE e.created_by = $1`,
            [teacherId]
        );
        const totalSubmissions = parseInt(totalSubmissionsResult.rows[0].count);

        // Average score across all exams created by this teacher
        const avgScoreResult = await pool.query(
            `SELECT AVG(er.score)
             FROM exam_results er
             JOIN exams e ON er.exam_id = e.exam_id
             WHERE e.created_by = $1`,
            [teacherId]
        );
        const averageScore = parseFloat(avgScoreResult.rows[0].avg || 0).toFixed(2);

        // Number of active, upcoming, and locked exams created by this teacher
        const examStatusCountsResult = await pool.query(
            `SELECT
                COUNT(CASE WHEN is_locked = TRUE THEN 1 END) AS locked_exams,
                COUNT(CASE WHEN is_locked = FALSE AND start_time > NOW() THEN 1 END) AS upcoming_exams,
                COUNT(CASE WHEN is_locked = FALSE AND end_time < NOW() THEN 1 END) AS ended_exams,
                COUNT(CASE WHEN is_locked = FALSE AND start_time <= NOW() AND (end_time IS NULL OR end_time >= NOW()) THEN 1 END) AS active_exams
             FROM exams
             WHERE created_by = $1`,
            [teacherId]
        );
        const examStatusCounts = examStatusCountsResult.rows[0];

        res.json({
            totalExams,
            totalStudentsTaken,
            totalSubmissions,
            averageScore,
            lockedExams: parseInt(examStatusCounts.locked_exams || 0),
            upcomingExams: parseInt(examStatusCounts.upcoming_exams || 0),
            endedExams: parseInt(examStatusCounts.ended_exams || 0),
            activeExams: parseInt(examStatusCounts.active_exams || 0)
        });

    } catch (error) {
        console.error("Error fetching teacher stats:", error);
        res.status(500).json({ error: "Failed to fetch teacher statistics." });
    }
});

/**
 * @route GET /api/exams/available-for-student/:studentId
 * @description Fetch exams available for a specific student, considering their class level,
 * exam lock status, start/end times, and previous submissions for retake logic.
 * @access Student (only for their own ID)
 * @param {string} studentId - The ID of the student.
 */
router.get('/available-for-student/:studentId', auth, async (req, res) => {
    const studentId = parseInt(req.params.studentId);
    // Ensure the requesting user is the student themselves or an admin
    if (req.user.id !== studentId && !req.user.is_admin) {
        return res.status(403).json({ error: "Access denied. You can only view exams available to your own account." });
    }

    try {
        // Fetch student's class level
        const studentResult = await pool.query(
            `SELECT class_level_id FROM users WHERE id = $1 AND role = 'student'`,
            [studentId]
        );
        if (studentResult.rows.length === 0) {
            return res.status(404).json({ error: "Student not found or not a student role." });
        }
        const studentClassLevelId = studentResult.rows[0].class_level_id;

        if (!studentClassLevelId) {
            return res.status(200).json([]); // No exams if student has no class level assigned
        }

        const now = new Date();

        // Query for exams available to this student's class level, not locked, and within timeframes
        // Also join with exam_results to check if the student has already submitted and when
        const examsQuery = `
            SELECT
                e.exam_id,
                e.title,
                e.description,
                e.duration_minutes,
                e.pass_mark,
                e.exam_type,
                e.start_time,
                e.end_time,
                e.is_locked,
                e.updated_at AS exam_version_timestamp, -- Exam's last update time
                s.name as subject_name,
                cl.level_name as class_level_name,
                er.submission_date IS NOT NULL AS has_submitted,
                er.exam_version_timestamp AS last_submission_version -- Version of exam at last submission
            FROM exams e
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
            LEFT JOIN exam_results er ON e.exam_id = er.exam_id AND er.student_id = $1
            WHERE
                e.class_level_id = $2 AND
                e.is_locked = FALSE AND
                (e.start_time IS NULL OR e.start_time <= NOW())
            ORDER BY e.start_time ASC, e.title ASC;
        `;

        const { rows: exams } = await pool.query(examsQuery, [studentId, studentClassLevelId]);

        // Filter out exams that are past their end time, unless they are retakable
        const availableExams = exams.filter(exam => {
            const endTime = exam.end_time ? new Date(exam.end_time) : null;
            const examLastUpdated = new Date(exam.exam_version_timestamp);
            const lastSubmissionVersion = exam.last_submission_version ? new Date(exam.last_submission_version) : null;

            // If exam has ended and is not retakable (i.e., not updated since last submission)
            if (endTime && now > endTime && exam.has_submitted && examLastUpdated <= lastSubmissionVersion) {
                return false; // Exam ended and already taken, no retake allowed
            }
            // If exam has ended but is retakable (updated since last submission)
            if (endTime && now > endTime && exam.has_submitted && examLastUpdated > lastSubmissionVersion) {
                return true; // Allow retake
            }
            // If exam has not ended yet, or has no end time, it's available
            if (!endTime || now <= endTime) {
                return true;
            }
            return false; // Default catch-all, should not be reached often
        });

        res.json(availableExams);

    } catch (error) {
        console.error("Error fetching available exams for student:", error);
        res.status(500).json({ error: "Failed to fetch available exams." });
    }
});


/**
 * @route GET /api/exams
 * @description Fetch all exams with optional filters.
 * @access Authenticated (admin, teacher, student can view exams)
 * @queryParam {number} subject_id - Filter by subject.
 * @queryParam {number} class_level_id - Filter by class level.
 * @queryParam {string} exam_type - Filter by exam type (e.g., 'quiz', 'midterm', 'final').
 * @queryParam {string} term - Filter by term.
 * @queryParam {string} session - Filter by academic session.
 * @queryParam {number} created_by - Filter by user who created the exam (for teachers).
 */
router.get('/', auth, async (req, res) => {
  try {
    const { subject_id, class_level_id, exam_type, term, session, created_by } = req.query;
    let query = `
      SELECT e.exam_id, e.title, e.description, e.duration_minutes, e.pass_mark, e.exam_type,
             e.start_time, e.end_time, e.is_locked, e.created_at, e.updated_at, e.created_by,
             s.name as subject_name, cl.level_name as class_level_name,
             COUNT(q.question_id) AS total_questions,
             SUM(q.marks) AS total_marks_possible
      FROM exams e
      LEFT JOIN subjects s ON e.subject_id = s.subject_id
      LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
      LEFT JOIN exam_sections es ON e.exam_id = es.exam_id
      LEFT JOIN questions q ON es.section_id = q.section_id
    `;
    const params = [];
    const conditions = [];

    if (subject_id) {
      conditions.push(`e.subject_id = $${params.push(subject_id)}`);
    }
    if (class_level_id) {
      conditions.push(`e.class_level_id = $${params.push(class_level_id)}`);
    }
    if (exam_type) {
      conditions.push(`e.exam_type ILIKE $${params.push(`%${exam_type}%`)}`);
    }
    if (term) {
      conditions.push(`e.term ILIKE $${params.push(`%${term}%`)}`);
    }
    if (session) {
      conditions.push(`e.session ILIKE $${params.push(`%${session}%`)}`);
    }
    // Filter by created_by for teachers
    if (created_by && req.user.role === 'teacher' && req.user.id === parseInt(created_by)) {
        conditions.push(`e.created_by = $${params.push(created_by)}`);
    } else if (created_by && req.user.is_admin) {
        // Admin can filter by any created_by ID
        conditions.push(`e.created_by = $${params.push(created_by)}`);
    }


    if (conditions.length > 0) {
      query += ` WHERE ` + conditions.join(' AND ');
    }

    query += `
      GROUP BY e.exam_id, s.name, cl.level_name
      ORDER BY e.created_at DESC;
    `;

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error("Error fetching exams:", error);
    res.status(500).json({ error: "Failed to fetch exams." });
  }
});

/**
 * @route GET /api/exams/:id
 * @description Fetch a single exam by ID, including its sections and questions.
 * @access Authenticated (admin, teacher, student can view a specific exam)
 * @param {string} id - The exam_id.
 */
router.get('/:id', auth, async (req, res) => {
  const { id } = req.params;
  try {
    const exam = await getExamWithSectionsAndQuestions(id);
    if (!exam) {
      return res.status(404).json({ error: "Exam not found." });
    }
    res.json(exam);
  } catch (error) {
    console.error(`Error fetching exam ${id}:`, error);
    res.status(500).json({ error: "Failed to fetch exam details." });
  }
});

/**
 * @route POST /api/exams
 * @description Create a new exam.
 * @access Admin, Teacher
 * @body {object} examData - Details of the exam, including title, description, duration, etc.
 * @body {Array<object>} sections - Array of section objects, each containing questions.
 */
router.post('/', auth, isAdminOrTeacher, async (req, res) => {
  const {
    title,
    description,
    subject_id,
    class_level_id,
    duration_minutes,
    pass_mark,
    exam_type,
    start_time,
    end_time,
    is_locked = false, // Default to false if not provided
    term,
    session,
    sections // This will be the structured JSONB data
  } = req.body;

  // Basic validation
  if (!title || !subject_id || !class_level_id || !duration_minutes || !exam_type || !term || !session || !sections || sections.length === 0) {
    return res.status(400).json({ error: "Missing required exam fields or sections." });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN'); // Start transaction

    // 1. Insert into exams table, including created_by
    // NOTE: Ensure your 'exams' table has a 'created_by' column (INTEGER REFERENCES users(id))
    const examInsertQuery = `
      INSERT INTO exams (
        title, description, subject_id, class_level_id, duration_minutes,
        pass_mark, exam_type, start_time, end_time, is_locked, term, session, sections, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14)
      RETURNING exam_id;
    `;
    const examResult = await client.query(examInsertQuery, [
      title,
      description,
      subject_id,
      class_level_id,
      duration_minutes,
      pass_mark,
      exam_type,
      start_time,
      end_time,
      is_locked,
      term,
      session,
      JSON.stringify(sections), // Store sections as JSONB
      req.user.id // Set created_by to the ID of the authenticated user
    ]);
    const examId = examResult.rows[0].exam_id;

    await client.query('COMMIT'); // Commit transaction
    res.status(201).json({ message: "Exam created successfully.", examId });
  } catch (error) {
    await client.query('ROLLBACK'); // Rollback on error
    console.error("Error creating exam:", error);
    if (error.code === '23503') { // Foreign key violation
        return res.status(400).json({ error: "Invalid subject ID or class level ID." });
    }
    res.status(500).json({ error: "Failed to create exam: " + error.message });
  } finally {
    client.release();
  }
});

/**
 * @route PUT /api/exams/:id
 * @description Update an existing exam.
 * @access Admin, Teacher
 * @param {string} id - The exam_id to update.
 * @body {object} examData - Updated details of the exam.
 * @body {Array<object>} sections - Updated array of section objects, each containing questions.
 */
router.put('/:id', auth, isAdminOrTeacher, async (req, res) => {
  const { id } = req.params;
  const {
    title,
    description,
    subject_id,
    class_level_id,
    duration_minutes,
    pass_mark,
    exam_type,
    start_time,
    end_time,
    is_locked,
    term,
    session,
    sections // This will be the structured JSONB data
  } = req.body;

  // Basic validation
  if (!title || !subject_id || !class_level_id || !duration_minutes || !exam_type || !term || !session || !sections || sections.length === 0) {
    return res.status(400).json({ error: "Missing required exam fields or sections." });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN'); // Start transaction

    // Optional: Check if the teacher is the creator of the exam before allowing update
    const examOwnerCheck = await client.query('SELECT created_by FROM exams WHERE exam_id = $1', [id]);
    if (examOwnerCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: "Exam not found." });
    }
    const examCreatorId = examOwnerCheck.rows[0].created_by;

    // If user is a teacher and not the creator, deny access
    if (req.user.role === 'teacher' && req.user.id !== examCreatorId) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: "Access denied. You can only edit exams you created." });
    }

    // 1. Update exams table
    const examUpdateQuery = `
      UPDATE exams
      SET title = $1, description = $2, subject_id = $3, class_level_id = $4,
          duration_minutes = $5, pass_mark = $6, exam_type = $7,
          start_time = $8, end_time = $9, is_locked = $10,
          term = $11, session = $12, sections = $13::jsonb, updated_at = NOW()
      WHERE exam_id = $14
      RETURNING exam_id;
    `;
    const examResult = await client.query(examUpdateQuery, [
      title,
      description,
      subject_id,
      class_level_id,
      duration_minutes,
      pass_mark,
      exam_type,
      start_time,
      end_time,
      is_locked,
      term,
      session,
      JSON.stringify(sections), // Update sections as JSONB
      id
    ]);

    if (examResult.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: "Exam not found." });
    }

    await client.query('COMMIT'); // Commit transaction
    res.status(200).json({ message: "Exam updated successfully." });
  } catch (error) {
    await client.query('ROLLBACK'); // Rollback on error
    console.error("Error updating exam:", error);
    if (error.code === '23503') { // Foreign key violation
        return res.status(400).json({ error: "Invalid subject ID or class level ID." });
    }
    res.status(500).json({ error: "Failed to update exam: " + error.message });
  } finally {
    client.release();
  }
});

/**
 * @route DELETE /api/exams/:id
 * @description Delete an exam.
 * @access Admin, Teacher
 * @param {string} id - The exam_id to delete.
 */
router.delete('/:id', auth, isAdminOrTeacher, async (req, res) => {
  const { id } = req.params;
  const client = await pool.connect();
  try {
    await client.query('BEGIN'); // Start transaction

    // Optional: Check if the teacher is the creator of the exam before allowing deletion
    const examOwnerCheck = await client.query('SELECT created_by FROM exams WHERE exam_id = $1', [id]);
    if (examOwnerCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: "Exam not found." });
    }
    const examCreatorId = examOwnerCheck.rows[0].created_by;

    // If user is a teacher and not the creator, deny access
    if (req.user.role === 'teacher' && req.user.id !== examCreatorId) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: "Access denied. You can only delete exams you created." });
    }

    // Professional Check: Prevent deletion if there are any results associated with this exam.
    const resultsCheck = await client.query("SELECT 1 FROM exam_results WHERE exam_id = $1 LIMIT 1", [id]);
    if (resultsCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: "Cannot delete exam. It has associated student results. Please delete results first or archive the exam." });
    }

    // Delete exam sessions related to this exam
    await client.query("DELETE FROM exam_sessions WHERE exam_id = $1", [id]);

    // Delete the exam itself. This will also cascade delete sections and questions
    // if your database schema is set up with ON DELETE CASCADE for foreign keys,
    // which is recommended if sections and questions are separate tables.
    // If sections are stored as JSONB within the exam, this single delete is sufficient.
    const deleteResult = await client.query("DELETE FROM exams WHERE exam_id = $1", [id]);

    if (deleteResult.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: "Exam not found." });
    }

    await client.query('COMMIT'); // Commit transaction
    res.status(200).json({ message: "Exam deleted successfully." });
  } catch (error) {
    await client.query('ROLLBACK'); // Rollback on error
    console.error("Error deleting exam:", error);
    res.status(500).json({ error: "Failed to delete exam: " + error.message });
  } finally {
    client.release();
  }
});

/**
 * @route POST /api/exams/upload-image
 * @description Upload an image for a question and return its Cloudinary URL.
 * @access Admin, Teacher
 * @body {File} image - The image file to upload.
 */
router.post('/upload-image', auth, isAdminOrTeacher, upload.single('image'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: "No image file provided." });
        }
        const imageUrl = await uploadQuestionImageToCloudinary(req.file.buffer, req.file.mimetype);
        res.status(200).json({ url: imageUrl, type: req.file.mimetype });
    } catch (error) {
        console.error("Error uploading question image to Cloudinary:", error);
        res.status(500).json({ error: "Failed to upload image: " + error.message });
    }
});


module.exports = router;
