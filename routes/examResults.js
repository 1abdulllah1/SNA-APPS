// routes/examResults.js
const express = require("express");
const router = express.Router();
const pool = require("../database/db");
const auth = require("../middlewares/auth");
const { getExamWithSectionsAndQuestions } = require('./exams'); // Import the helper function

// Middleware to ensure only admins or teachers can access these routes for CUD (Create, Update, Delete)
const isAdminOrTeacher = (req, res, next) => {
  if (!req.user || (!req.user.is_admin && req.user.role !== 'teacher')) {
    return res.status(403).json({ error: "Access denied. Admin or Teacher privileges required." });
  }
  next();
};

// --- Helper Functions ---
function getGradeAndRemark(score) {
    if (isNaN(score) || score === null) return { grade: 'N/A', remark: 'N/A' };
    const p = Math.round(score);
    if (p >= 90) return { grade: 'A*', remark: 'Distinction' };
    if (p >= 80) return { grade: 'A', remark: 'Excellent' };
    if (p >= 75) return { grade: 'B2', remark: 'Very Good' };
    if (p >= 70) return { grade: 'B3', remark: 'Good' };
    if (p >= 65) return { grade: 'C4', remark: 'Credit' };
    if (p >= 60) return { grade: 'C5', remark: 'Pass' };
    if (p >= 50) return { grade: 'C6', remark: 'Average' };
    if (p >= 45) return { grade: 'D7', remark: 'Fair' };
    if (p >= 40) return { grade: 'E8', remark: 'Weak Pass' };
    return { grade: 'F9', remark: 'Fail' };
}

/**
 * @route GET /api/exam-results/all
 * @description Get all exam results. Accessible by Admin and Teacher.
 * @access Admin, Teacher
 */
router.get('/all', auth, isAdminOrTeacher, async (req, res) => {
    try {
        // Add filters for exam_name, class_level_id, subject_id, and student_id
        const { exam_name, class_level_id, subject_id, student_id } = req.query;
        let query = `
            SELECT
                er.result_id,
                er.student_id,
                u.username AS student_username, -- Changed to student_username
                u.full_name AS student_full_name, -- Added student_full_name
                u.admission_number,
                e.exam_id,
                e.title AS exam_title,
                s.name AS subject_name,
                cl.level_name AS class_level_name,
                er.score,
                er.raw_score_obtained,
                er.total_possible_marks,
                er.submission_date,
                er.time_taken_seconds,
                er.exam_version_timestamp,
                er.answers AS student_answers,
                e.exam_type,
                e.term,
                e.session
            FROM exam_results er
            JOIN users u ON er.student_id = u.id
            JOIN exams e ON er.exam_id = e.exam_id
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
            WHERE 1=1
        `;
        const params = [];
        let paramIndex = 1;

        if (exam_name) {
            query += ` AND LOWER(e.title) LIKE LOWER($${paramIndex++})`;
            params.push(`%${exam_name}%`);
        }
        if (class_level_id) {
            query += ` AND e.class_level_id = $${paramIndex++}`;
            params.push(class_level_id);
        }
        if (subject_id) {
            query += ` AND e.subject_id = $${paramIndex++}`;
            params.push(subject_id);
        }
        if (student_id) { // New filter for student_id
            query += ` AND er.student_id = $${paramIndex++}`;
            params.push(student_id);
        }

        query += ` ORDER BY er.submission_date DESC;`;

        const { rows } = await pool.query(query, params);
        res.json(rows);
    } catch (error) {
        console.error("Error fetching all exam results:", error);
        res.status(500).json({ error: "Failed to fetch all exam results." });
    }
});

/**
 * @route GET /api/exam-results/my-results
 * @description Get all exam results for the authenticated student.
 * @access Student
 */
router.get('/my-results', auth, async (req, res) => {
    const studentId = req.user.id;
    try {
        // Add filters for exam_name, class_level_id, subject_id
        const { exam_name, class_level_id, subject_id } = req.query;
        let query = `
            SELECT
                er.result_id,
                er.student_id,
                u.username AS student_username,
                u.full_name AS student_full_name,
                u.admission_number,
                e.exam_id,
                e.title AS exam_title,
                s.name AS subject_name,
                cl.level_name AS class_level_name,
                er.score,
                er.raw_score_obtained,
                er.total_possible_marks,
                er.submission_date,
                er.time_taken_seconds,
                er.exam_version_timestamp,
                er.answers AS student_answers,
                e.exam_type,
                e.term,
                e.session
            FROM exam_results er
            JOIN users u ON er.student_id = u.id
            JOIN exams e ON er.exam_id = e.exam_id
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
            WHERE er.student_id = $1
        `;
        const params = [studentId];
        let paramIndex = 2; // Start from 2 because $1 is studentId

        if (exam_name) {
            query += ` AND LOWER(e.title) LIKE LOWER($${paramIndex++})`;
            params.push(`%${exam_name}%`);
        }
        if (class_level_id) {
            query += ` AND e.class_level_id = $${paramIndex++}`;
            params.push(class_level_id);
        }
        if (subject_id) {
            query += ` AND e.subject_id = $${paramIndex++}`;
            params.push(subject_id);
        }

        query += ` ORDER BY er.submission_date DESC;`;

        const { rows } = await pool.query(query, params);
        res.json(rows);
    } catch (error) {
        console.error("Error fetching student's exam results:", error);
        res.status(500).json({ error: "Failed to fetch your exam results." });
    }
});

/**
 * @route GET /api/exam-results/exam/:examId/all-students
 * @description Get all exam results for a specific exam, across all students. Accessible by Admin and Teacher.
 * @access Admin, Teacher
 */
router.get('/exam/:examId/all-students', auth, isAdminOrTeacher, async (req, res) => {
    const { examId } = req.params;

    if (isNaN(parseInt(examId))) {
        return res.status(400).json({ error: "Invalid Exam ID format." });
    }

    try {
        const query = `
            SELECT
                er.result_id,
                er.student_id,
                u.username AS student_username,
                u.full_name AS student_full_name,
                u.admission_number,
                e.exam_id,
                e.title AS exam_title,
                s.name AS subject_name,
                cl.level_name AS class_level_name,
                er.score,
                er.raw_score_obtained,
                er.total_possible_marks,
                er.submission_date,
                er.time_taken_seconds,
                er.exam_version_timestamp,
                er.answers AS student_answers,
                e.exam_type,
                e.term,
                e.session
            FROM exam_results er
            JOIN users u ON er.student_id = u.id
            JOIN exams e ON er.exam_id = e.exam_id
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
            WHERE er.exam_id = $1
            ORDER BY u.full_name ASC, er.submission_date DESC;
        `;
        const { rows } = await pool.query(query, [examId]);
        res.json(rows);
    } catch (error) {
        console.error("Error fetching all student results for specific exam:", error);
        res.status(500).json({ error: "Failed to fetch exam results for this exam." });
    }
});


/**
 * @route GET /api/exam-results/:resultId
 * @description Get a specific exam result by result_id. Accessible by Admin, Teacher, or the student who owns the result.
 * @access Admin, Teacher, or Owner Student
 */
router.get('/:resultId', auth, async (req, res) => {
    const { resultId } = req.params;
    const requestingUser = req.user;

    if (isNaN(parseInt(resultId))) {
        return res.status(400).json({ error: "Invalid Result ID format." });
    }

    try {
        const client = await pool.connect();
        const resultQuery = `
            SELECT
                er.result_id,
                er.student_id,
                u.username AS student_username,
                u.full_name AS student_full_name,
                u.admission_number,
                e.exam_id,
                e.title AS exam_title,
                e.description AS exam_description,
                e.duration_minutes,
                e.pass_mark,
                e.exam_type,
                e.term,
                e.session,
                s.name AS subject_name,
                cl.level_name AS class_level_name,
                er.score,
                er.raw_score_obtained,
                er.total_possible_marks,
                er.submission_date,
                er.time_taken_seconds,
                er.answers AS student_answers,
                e.updated_at AS exam_version_timestamp
                -- Removed e.sections AS exam_sections_structure as we'll use getExamWithSectionsAndQuestions
            FROM exam_results er
            JOIN users u ON er.student_id = u.id
            JOIN exams e ON er.exam_id = e.exam_id
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
            WHERE er.result_id = $1;
        `;
        const result = await client.query(resultQuery, [resultId]);

        if (result.rows.length === 0) {
            client.release();
            return res.status(404).json({ error: "Exam result not found." });
        }

        const examResult = result.rows[0];

        // Authorization check: Admin/Teacher can view any result, student can only view their own
        if (!requestingUser.is_admin && requestingUser.role !== 'teacher' && requestingUser.id !== parseInt(examResult.student_id)) {
            client.release();
            return res.status(403).json({ error: "Access denied. You can only view your own exam results." });
        }

        // --- NEW LOGIC FOR FETCHING QUESTIONS FOR REVIEW AND RECALCULATING SCORE ---
        let questionsForReview = [];
        let totalPossibleMarksCalculated = 0; // To recalculate total possible marks based on actual questions
        let rawScoreObtainedCalculated = 0;   // To recalculate raw score

        // Fetch the full exam structure using the helper from exams.js
        // This ensures we get the most up-to-date and complete question details
        const fullExamDetails = await getExamWithSectionsAndQuestions(examResult.exam_id);

        if (fullExamDetails && fullExamDetails.sections && Array.isArray(fullExamDetails.sections)) {
            for (const section of fullExamDetails.sections) {
                if (section.questions && Array.isArray(section.questions)) {
                    for (const q of section.questions) {
                        // Ensure q.question_id is valid before accessing student_answers
                        // The issue was here: question_id was undefined, causing studentAnswer to be undefined.
                        // The fix is to ensure the question objects from getExamWithSectionsAndQuestions
                        // correctly have the question_id property.
                        const studentAnswer = examResult.student_answers && q.question_id !== undefined
                            ? examResult.student_answers[q.question_id]
                            : undefined;
                        const isCorrect = studentAnswer !== undefined && studentAnswer === q.correct_answer;

                        questionsForReview.push({
                            question_id: q.question_id, // Ensure this is correctly populated from the DB
                            question_text: q.question_text,
                            options: q.options, // Already an object {A: 'text', B: 'text'} from getExamWithSectionsAndQuestions
                            correct_answer: q.correct_answer,
                            explanation: q.explanation,
                            marks: q.marks,
                            student_answer: studentAnswer,
                            is_correct: isCorrect
                        });

                        // Recalculate total possible marks and raw score
                        totalPossibleMarksCalculated += q.marks || 0;
                        if (isCorrect) {
                            rawScoreObtainedCalculated += q.marks || 0;
                        }
                    }
                }
            }
        }

        // Update the examResult object with the correctly fetched questions and recalculated scores
        examResult.questions = questionsForReview;
        examResult.total_possible_marks = totalPossibleMarksCalculated;
        examResult.raw_score_obtained = rawScoreObtainedCalculated;
        examResult.score = totalPossibleMarksCalculated > 0
            ? parseFloat(((rawScoreObtainedCalculated / totalPossibleMarksCalculated) * 100).toFixed(2))
            : 0;

        // Recalculate grade and remark based on the new score
        const { grade, remark } = getGradeAndRemark(examResult.score);
        examResult.overall_grade = grade;
        examResult.overall_remark = remark;

        console.log('Questions for Review (after processing):', examResult.questions); // Debugging

        client.release();
        res.json(examResult);

    } catch (error) {
        console.error("Error fetching detailed exam result:", error);
        res.status(500).json({ error: "Failed to fetch detailed exam result: " + error.message });
    }
});

/**
 * @route GET /api/exam-results/student/:studentId/exam/:examId
 * @description Get a specific exam result for a given student and exam. Accessible by Admin, Teacher, or the student themselves.
 * @access Admin, Teacher, or Owner Student
 */
router.get('/student/:studentId/exam/:examId', auth, async (req, res) => {
    const { studentId, examId } = req.params;
    const requestingUser = req.user;

    if (isNaN(parseInt(studentId)) || isNaN(parseInt(examId))) {
        return res.status(400).json({ error: "Invalid ID format." });
    }

    // Authorization check: Admin/Teacher can view any result, student can only view their own
    if (!requestingUser.is_admin && requestingUser.role !== 'teacher' && requestingUser.id !== parseInt(studentId)) {
        return res.status(403).json({ error: "Access denied. You can only view your own exam results." });
    }

    try {
        const client = await pool.connect();
        const resultQuery = `
            SELECT
                er.result_id,
                er.student_id,
                u.username AS student_username,
                u.full_name AS student_full_name,
                u.admission_number,
                e.exam_id,
                e.title AS exam_title,
                e.description AS exam_description,
                e.duration_minutes,
                e.pass_mark,
                e.exam_type,
                e.term,
                e.session,
                s.name AS subject_name,
                cl.level_name AS class_level_name,
                er.score,
                er.raw_score_obtained,
                er.total_possible_marks,
                er.submission_date,
                er.time_taken_seconds,
                er.answers AS student_answers,
                e.updated_at AS exam_version_timestamp
                -- Removed e.sections AS exam_sections_structure as we'll use getExamWithSectionsAndQuestions
            FROM exam_results er
            JOIN users u ON er.student_id = u.id
            JOIN exams e ON er.exam_id = e.exam_id
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            LEFT JOIN class_levels cl ON e.class_level_id = cl.level_id
            WHERE er.student_id = $1 AND er.exam_id = $2;
        `;
        const result = await client.query(resultQuery, [studentId, examId]);

        if (result.rows.length === 0) {
            client.release();
            return res.status(404).json({ error: "Exam result not found for this student and exam." });
        }

        const examResult = result.rows[0];

        // --- NEW LOGIC FOR FETCHING QUESTIONS FOR REVIEW AND RECALCULATING SCORE ---
        let questionsForReview = [];
        let totalPossibleMarksCalculated = 0;
        let rawScoreObtainedCalculated = 0;

        // Fetch the full exam structure using the helper from exams.js
        const fullExamDetails = await getExamWithSectionsAndQuestions(examResult.exam_id);

        if (fullExamDetails && fullExamDetails.sections && Array.isArray(fullExamDetails.sections)) {
            for (const section of fullExamDetails.sections) {
                if (section.questions && Array.isArray(section.questions)) {
                    for (const q of section.questions) {
                        const studentAnswer = examResult.student_answers && q.question_id !== undefined
                            ? examResult.student_answers[q.question_id]
                            : undefined;
                        const isCorrect = studentAnswer !== undefined && studentAnswer === q.correct_answer;

                        questionsForReview.push({
                            question_id: q.question_id,
                            question_text: q.question_text,
                            options: q.options,
                            correct_answer: q.correct_answer,
                            explanation: q.explanation,
                            marks: q.marks,
                            student_answer: studentAnswer,
                            is_correct: isCorrect
                        });

                        totalPossibleMarksCalculated += q.marks || 0;
                        if (isCorrect) {
                            rawScoreObtainedCalculated += q.marks || 0;
                        }
                    }
                }
            }
        }

        examResult.questions = questionsForReview;
        examResult.total_possible_marks = totalPossibleMarksCalculated;
        examResult.raw_score_obtained = rawScoreObtainedCalculated;
        examResult.score = totalPossibleMarksCalculated > 0
            ? parseFloat(((rawScoreObtainedCalculated / totalPossibleMarksCalculated) * 100).toFixed(2))
            : 0;

        const { grade, remark } = getGradeAndRemark(examResult.score);
        examResult.overall_grade = grade;
        examResult.overall_remark = remark;

        console.log('Questions for Review (student/exam route, after processing):', examResult.questions); // Debugging

        client.release();
        res.json(examResult);

    } catch (error) {
        console.error("Error fetching specific student exam result:", error);
        res.status(500).json({ error: "Failed to fetch specific exam result: " + error.message });
    }
});

// --- Report Card Metadata Routes ---
/**
 * @route GET /api/exam-results/report-card-meta/:studentId/:term/:session
 * @description Get report card metadata for a specific student, term, and session.
 * @access Admin, Teacher, or Owner Student
 */
router.get('/report-card-meta/:studentId/:term/:session', auth, async (req, res) => {
    const { studentId, term, session } = req.params;
    const requestingUser = req.user;
    if (isNaN(parseInt(studentId))) {
        return res.status(400).json({ error: "Invalid Student ID format." });
    }
    // Authorization: Admin/Teacher can view any, student can only view their own
    if (!requestingUser.is_admin && requestingUser.role !== 'teacher' && requestingUser.id !== parseInt(studentId)) {
        return res.status(403).json({ error: "Access denied. You can only view your own report card." });
    }
    try {
        const result = await pool.query(
            `SELECT * FROM report_card_meta WHERE student_id = $1 AND term = $2 AND session = $3`,
            [studentId, term.toUpperCase(), session]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: "Report card metadata not found." });
        }
        res.json(result.rows[0]);
    } catch (error) {
        console.error("Error fetching report card metadata:", error);
        res.status(500).json({ error: "Failed to fetch report card metadata." });
    }
});

/**
 * @route POST /api/exam-results/report-card-meta - Create or Update metadata
 * @description Create or update report card metadata. Admin or Teacher only.
 * @access Admin, Teacher
 */
router.post('/report-card-meta', auth, isAdminOrTeacher, async (req, res) => {
    const {
        student_id, term, session, teacher_comment, principal_comment,
        next_term_begins, teacher_signature_url, principal_signature_url,
        psychomotor_assessment, affective_domain, other_assessments,
        class_teacher_name, class_teacher_id // Added class_teacher_name and class_teacher_id
    } = req.body;

    if (!student_id || !term || !session) {
        return res.status(400).json({ error: "Missing required report card metadata fields: studentId, term, session." });
    }

    try {
        const result = await pool.query(
            `INSERT INTO report_card_meta (
                student_id, term, session, teacher_comment, principal_comment,
                next_term_begins, teacher_signature_url, principal_signature_url,
                psychomotor_assessment, affective_domain, other_assessments,
                class_teacher_name, class_teacher_id
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            ON CONFLICT (student_id, term, session) DO UPDATE SET
                teacher_comment = EXCLUDED.teacher_comment,
                principal_comment = EXCLUDED.principal_comment,
                next_term_begins = EXCLUDED.next_term_begins,
                teacher_signature_url = EXCLUDED.teacher_signature_url,
                principal_signature_url = EXCLUDED.principal_signature_url,
                psychomotor_assessment = EXCLUDED.psychomotor_assessment,
                affective_domain = EXCLUDED.affective_domain,
                other_assessments = EXCLUDED.other_assessments,
                class_teacher_name = EXCLUDED.class_teacher_name,
                class_teacher_id = EXCLUDED.class_teacher_id,
                updated_at = NOW()
            RETURNING *;`,
            [
                student_id, term.toUpperCase(), session, teacher_comment || null, principal_comment || null,
                next_term_begins || null, teacher_signature_url || null, principal_signature_url || null,
                psychomotor_assessment || {}, affective_domain || {}, other_assessments || {},
                class_teacher_name || null, class_teacher_id || null
            ]
        );
        res.status(200).json(result.rows[0]);
    } catch (error) {
        console.error("Error creating/updating report card metadata:", error);
        res.status(500).json({ error: "Failed to save report card metadata: " + error.message });
    }
});

/**
 * @route GET /api/exam-results/report-card/:studentId/:term/:session
 * @description Generate a comprehensive report card for a student for a given term and session.
 * @access Admin, Teacher, or Owner Student
 */
router.get('/report-card/:studentId/:term/:session', auth, async (req, res) => {
    const { studentId, term, session } = req.params;
    const requestingUser = req.user;

    if (isNaN(parseInt(studentId))) {
        return res.status(400).json({ error: "Invalid Student ID format." });
    }

    // Authorization: Admin/Teacher can view any, student can only view their own
    if (!requestingUser.is_admin && requestingUser.role !== 'teacher' && requestingUser.id !== parseInt(studentId)) {
        return res.status(403).json({ error: "Access denied. You can only view your own report card." });
    }

    try {
        const client = await pool.connect();

        // 1. Fetch student details
        const studentQuery = await client.query(
            `SELECT id, full_name, admission_number, class_level_id, gender, dob FROM users WHERE id = $1 AND role = 'student'`,
            [studentId]
        );
        if (studentQuery.rows.length === 0) {
            client.release();
            return res.status(404).json({ error: "Student not found or is not a student." });
        }
        const student = studentQuery.rows[0];

        // 2. Fetch class level name
        const classLevelQuery = await client.query(
            `SELECT level_name FROM class_levels WHERE level_id = $1`,
            [student.class_level_id]
        );
        const classLevelName = classLevelQuery.rows.length > 0 ? classLevelQuery.rows[0].level_name : 'N/A';

        // 3. Fetch all exam results for the student for the given term and session
        const resultsQuery = `
            SELECT
                er.exam_id,
                e.title AS exam_title,
                s.name AS subject_name,
                er.score,
                er.raw_score_obtained,
                er.total_possible_marks,
                e.max_score AS exam_max_score, -- Max score defined in the exam itself
                e.pass_mark
            FROM exam_results er
            JOIN exams e ON er.exam_id = e.exam_id
            LEFT JOIN subjects s ON e.subject_id = s.subject_id
            WHERE er.student_id = $1 AND e.term = $2 AND e.session = $3
            ORDER BY s.name ASC;
        `;
        const examResults = await client.query(resultsQuery, [studentId, term.toUpperCase(), session]);

        let totalOverallScore = 0;
        let totalOverallPossibleMarks = 0;
        const subjectResults = {};

        examResults.rows.forEach(res => {
            const subjectName = res.subject_name || 'Unknown Subject';
            if (!subjectResults[subjectName]) {
                subjectResults[subjectName] = {
                    totalScore: 0,
                    totalPossible: 0,
                    exams: []
                };
            }
            // Use raw_score_obtained and total_possible_marks from exam_results for subject totals
            subjectResults[subjectName].totalScore += parseFloat(res.raw_score_obtained || 0);
            subjectResults[subjectName].totalPossible += parseFloat(res.total_possible_marks || 0);
            subjectResults[subjectName].exams.push({
                exam_title: res.exam_title,
                score: parseFloat(res.score || 0),
                raw_score_obtained: parseFloat(res.raw_score_obtained || 0),
                total_possible_marks: parseFloat(res.total_possible_marks || 0),
                pass_mark: res.pass_mark
            });

            totalOverallScore += parseFloat(res.raw_score_obtained || 0);
            totalOverallPossibleMarks += parseFloat(res.total_possible_marks || 0);
        });

        // Calculate subject averages and grades
        const formattedSubjectResults = Object.keys(subjectResults).map(subjectName => {
            const subject = subjectResults[subjectName];
            const averagePercentage = subject.totalPossible > 0 ? (subject.totalScore / subject.totalPossible) * 100 : 0;
            const { grade, remark } = getGradeAndRemark(averagePercentage);
            return {
                subject_name: subjectName,
                total_score_obtained: parseFloat(subject.totalScore.toFixed(2)),
                total_possible_marks: parseFloat(subject.totalPossible.toFixed(2)),
                average_percentage: parseFloat(averagePercentage.toFixed(2)),
                grade: grade,
                remark: remark,
                exams: subject.exams
            };
        });

        const overallPercentage = totalOverallPossibleMarks > 0 ? (totalOverallScore / totalOverallPossibleMarks) * 100 : 0;
        const { grade: overallGrade, remark: overallRemark } = getGradeAndRemark(overallPercentage);

        // 4. Fetch report card metadata
        const metadataQuery = await client.query(
            `SELECT * FROM report_card_meta WHERE student_id = $1 AND term = $2 AND session = $3`,
            [studentId, term.toUpperCase(), session]
        );
        const metadata = metadataQuery.rows.length > 0 ? metadataQuery.rows[0] : {};

        // 5. Determine class position (simple example: based on overall percentage for this term/session/class)
        // This is a simplified approach. A real-world system would need more robust class position calculation.
        const classResultsQuery = await client.query(
            `SELECT er.student_id, SUM(er.raw_score_obtained) as student_total_score, SUM(er.total_possible_marks) as student_total_possible
             FROM exam_results er
             JOIN exams e ON er.exam_id = e.exam_id
             JOIN users u ON er.student_id = u.id
             WHERE e.term = $1 AND e.session = $2 AND u.class_level_id = $3
             GROUP BY er.student_id
             ORDER BY student_total_score DESC;`,
            [term.toUpperCase(), session, student.class_level_id]
        );

        let classPosition = 'N/A';
        const sortedClassResults = classResultsQuery.rows.map((r, index) => ({
            student_id: r.student_id,
            overall_percentage: r.student_total_possible > 0 ? (parseFloat(r.student_total_score) / parseFloat(r.student_total_possible)) * 100 : 0,
            position: index + 1
        })).sort((a, b) => b.overall_percentage - a.overall_percentage); // Sort again to ensure correct position by percentage

        const studentRank = sortedClassResults.findIndex(r => r.student_id === studentId);
        if (studentRank !== -1) {
            classPosition = `${studentRank + 1} of ${sortedClassResults.length}`;
        }

        client.release();

        res.json({
            student_info: {
                id: student.id,
                full_name: student.full_name,
                admission_number: student.admission_number,
                class_level_name: classLevelName,
                gender: student.gender,
                dob: student.dob ? new Date(student.dob).toISOString().split('T')[0] : null,
                term: term,
                session: session
            },
            subject_results: formattedSubjectResults,
            overall_summary: {
                total_score_obtained: parseFloat(totalOverallScore.toFixed(2)),
                total_possible_marks: parseFloat(totalOverallPossibleMarks.toFixed(2)),
                overall_percentage: parseFloat(overallPercentage.toFixed(2)),
                overall_grade: overallGrade,
                overall_remark: overallRemark,
                class_position: metadata.class_position || classPosition // Use calculated position if not in meta, otherwise use meta
            },
            teacher_comment: metadata.teacher_comment || 'No comment provided.',
            principal_comment: metadata.principal_comment || 'No comment provided.', // Keep for now as it's in the DB schema
            next_term_begins: metadata.next_term_begins ? new Date(metadata.next_term_begins).toISOString().split('T')[0] : null,
            teacher_signature_url: metadata.teacher_signature_url || null,
            principal_signature_url: metadata.principal_signature_url || null, // Keep for now as it's in the DB schema
            psychomotor_assessment: metadata.psychomotor_assessment || {},
            affective_domain: metadata.affective_domain || {},
            other_assessments: metadata.other_assessments || {},
            class_teacher_name: metadata.class_teacher_name || 'N/A', // Pass teacher name
            class_teacher_id: metadata.class_teacher_id || null // Pass teacher ID
        });

    } catch (error) {
        console.error("Error generating report card:", error);
        res.status(500).json({ error: "Failed to generate report card: " + error.message });
    }
});


module.exports = router;
