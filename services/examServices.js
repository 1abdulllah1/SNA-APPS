const pool = require("../database/db");

/**
 * --- GLOBAL FIXES & ENHANCEMENTS ---
 * 1. Question Loading Fix: The SQL query now correctly joins through `exam_sections` to find questions, fixing the "exam has no questions" error.
 * 2. Question Shuffling: `ORDER BY RANDOM()` is used to shuffle questions for each session.
 * 3. Intelligent Retakes: Students can only retake an exam if it has been updated since their last submission.
 * 4. Save/Resume Progress: The service looks for in-progress sessions and returns saved answers and time.
 * 5. Individual Question Marks: Calculates score based on individual question marks.
 * 6. Enhanced Answer Storage: The 'answers' field in exam_results now stores a rich JSON array of question data
 * including student's answer and correctness for detailed review.
 */

// #region --- Start & Resume Exam Session ---

exports.startExamSession = async (userId, examId) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const examResult = await client.query(
            "SELECT *, updated_at as version_timestamp FROM exams WHERE exam_id = $1",
            [examId]
        );
        if (examResult.rows.length === 0) throw new Error("Exam not found.");
        const exam = examResult.rows[0];

        if (exam.is_locked) throw new Error("This exam is currently locked by the administrator.");

        const previousSubmission = await client.query(
            "SELECT exam_version_timestamp FROM exam_results WHERE student_id = $1 AND exam_id = $2",
            [userId, examId]
        );

        // Check for intelligent retakes: allow if exam has been updated since last submission
        if (previousSubmission.rows.length > 0) {
            const lastSubmissionTimestamp = new Date(previousSubmission.rows[0].exam_version_timestamp);
            const examLastUpdated = new Date(exam.version_timestamp);

            if (examLastUpdated <= lastSubmissionTimestamp) {
                // If the exam hasn't been updated since the last submission, prevent retake
                throw new Error("You have already submitted this exam, and it has not been updated since your last attempt. Retakes are not allowed unless the exam content is refreshed.");
            }
        }

        // Check for existing in-progress session
        const sessionResult = await client.query(
            "SELECT progress, time_remaining_seconds FROM exam_sessions WHERE user_id = $1 AND exam_id = $2 AND end_time IS NULL",
            [userId, examId]
        );

        let savedProgress = null;
        let savedTimeRemaining = exam.duration_minutes * 60; // Default to full exam duration

        if (sessionResult.rows.length > 0) {
            // Resume existing session
            savedProgress = sessionResult.rows[0].progress;
            savedTimeRemaining = sessionResult.rows[0].time_remaining_seconds;
            console.log(`Resuming session for user ${userId}, exam ${examId}. Time remaining: ${savedTimeRemaining}s`);
        } else {
            // Start a new session
            await client.query(
                "INSERT INTO exam_sessions (user_id, exam_id, start_time, time_remaining_seconds) VALUES ($1, $2, NOW(), $3)",
                [userId, examId, savedTimeRemaining]
            );
            console.log(`Started new session for user ${userId}, exam ${examId}. Duration: ${exam.duration_minutes}min`);
        }

        // Fetch exam sections and questions
        // Ensure to select all necessary fields for questions, including marks
        const sectionsResult = await client.query(
            `SELECT es.section_id, es.section_name, es.section_instructions, es.section_order,
                    jsonb_agg(jsonb_build_object(
                        'question_id', q.question_id,
                        'question_text', q.question_text,
                        'question_type', q.question_type,
                        'options', q.options,
                        'correct_answer', q.correct_answer,
                        'marks', q.marks, -- Ensure marks are selected
                        'explanation', q.explanation
                    ) ORDER BY RANDOM()) AS questions -- Shuffle questions within each section
             FROM exam_sections es
             JOIN questions q ON es.section_id = q.section_id
             WHERE es.exam_id = $1
             GROUP BY es.section_id, es.section_name, es.section_instructions, es.section_order
             ORDER BY es.section_order ASC`,
            [examId]
        );

        // If no sections or questions are found, throw an error
        if (sectionsResult.rows.length === 0 || sectionsResult.rows.every(s => !s.questions || s.questions.length === 0)) {
            throw new Error("This exam has no questions configured yet.");
        }

        exam.sections = sectionsResult.rows;

        await client.query('COMMIT');

        return {
            exam,
            savedProgress,
            timeRemaining: savedTimeRemaining,
            examVersionTimestamp: exam.version_timestamp // Pass the exam's current version
        };

    } catch (error) {
        await client.query('ROLLBACK');
        console.error("Error starting exam session:", error);
        throw error; // Re-throw for API route to catch and respond
    } finally {
        client.release();
    }
};

// #endregion

// #region --- Save Exam Progress ---

exports.saveExamProgress = async (userId, examId, answers, timeRemaining) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Update the existing exam session with current progress
        const result = await client.query(
            `UPDATE exam_sessions
             SET progress = $3, time_remaining_seconds = $4, last_accessed = NOW()
             WHERE user_id = $1 AND exam_id = $2 AND end_time IS NULL
             RETURNING *;`,
            [userId, examId, JSON.stringify(answers), timeRemaining]
        );

        if (result.rows.length === 0) {
            // This might happen if the session was somehow ended or not started.
            // In a robust system, you might want to restart the session or alert the user.
            throw new Error("No active exam session found to save progress for.");
        }

        await client.query('COMMIT');
        return { message: "Progress saved successfully!" };
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("Error saving exam progress:", error);
        throw error;
    } finally {
        client.release();
    }
};

// #endregion

// #region --- Submit Exam ---

exports.submitExam = async (userId, examId, studentAnswers, timeTakenSeconds) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Fetch exam details and its questions (including correct answers and marks)
        const examResult = await client.query(
            "SELECT exam_id, exam_type, duration_minutes, updated_at FROM exams WHERE exam_id = $1",
            [examId]
        );
        if (examResult.rows.length === 0) throw new Error("Exam not found.");
        const exam = examResult.rows[0];
        const examType = exam.exam_type; // Get exam_type for return

        // Fetch sections and questions for scoring
        const sectionsResult = await client.query(
            `SELECT es.section_id, es.section_name,
                    jsonb_agg(jsonb_build_object(
                        'question_id', q.question_id,
                        'question_text', q.question_text,
                        'question_type', q.question_type,
                        'options', q.options,
                        'correct_answer', q.correct_answer,
                        'marks', q.marks,
                        'explanation', q.explanation
                    )) AS questions
             FROM exam_sections es
             JOIN questions q ON es.section_id = q.section_id
             WHERE es.exam_id = $1
             GROUP BY es.section_id, es.section_name
             ORDER BY es.section_order ASC`,
            [examId]
        );

        if (sectionsResult.rows.length === 0) {
            throw new Error("No questions found for this exam to score.");
        }

        let totalScoreObtained = 0;
        let totalPossibleMarks = 0;
        const submittedQuestionsData = []; // To store questions with student answers for review

        // Process answers and calculate score
        for (const section of sectionsResult.rows) {
            for (const question of section.questions) {
                const questionIdStr = question.question_id.toString();
                const studentAnswer = studentAnswers[questionIdStr]; // Access directly from the object
                const isCorrect = (studentAnswer !== undefined && studentAnswer !== null && studentAnswer.toLowerCase() === question.correct_answer.toLowerCase()); // Case-insensitive comparison for short answers

                totalPossibleMarks += (question.marks || 0);

                if (isCorrect) {
                    totalScoreObtained += (question.marks || 0);
                }

                // Append comprehensive question data for detailed results review
                submittedQuestionsData.push({
                    question_id: question.question_id,
                    question_text: question.question_text,
                    question_type: question.question_type,
                    options: question.options,
                    correct_answer: question.correct_answer,
                    explanation: question.explanation || '',
                    marks: question.marks || 0,
                    student_answer: studentAnswer !== undefined ? studentAnswer : null, // Store null if not answered
                    is_correct: isCorrect
                });
            }
        }

        const percentageScore = totalPossibleMarks > 0 ? (totalScoreObtained / totalPossibleMarks) * 100 : 0;

        // 2. Save the exam result
        const resultInsertQuery = await client.query(
            `INSERT INTO exam_results (student_id, exam_id, score, raw_score_obtained, total_possible_marks, answers, submission_date, time_taken_seconds, exam_version_timestamp)
             VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, $8)
             ON CONFLICT (student_id, exam_id) DO UPDATE SET
                score = EXCLUDED.score,
                raw_score_obtained = EXCLUDED.raw_score_obtained,
                total_possible_marks = EXCLUDED.total_possible_marks,
                answers = EXCLUDED.answers,
                submission_date = NOW(),
                time_taken_seconds = EXCLUDED.time_taken_seconds,
                exam_version_timestamp = EXCLUDED.exam_version_timestamp
             RETURNING result_id;`,
            [userId, examId, percentageScore, totalScoreObtained, totalPossibleMarks, JSON.stringify(submittedQuestionsData), timeTakenSeconds, exam.updated_at] // Use exam.updated_at as exam_version_timestamp
        );
        const newResultId = resultInsertQuery.rows[0].result_id;

        // 3. End the exam session
        await client.query("UPDATE exam_sessions SET end_time = NOW(), progress = NULL, time_remaining_seconds = 0 WHERE user_id = $1 AND exam_id = $2", [userId, examId]);

        await client.query('COMMIT');

        return {
            resultId: newResultId,
            score: percentageScore,
            examType: examType // Return exam_type for redirection logic
        };

    } catch (error) {
        await client.query('ROLLBACK');
        console.error("Error submitting exam:", error);
        throw error;
    } finally {
        client.release();
    }
};

// #endregion
