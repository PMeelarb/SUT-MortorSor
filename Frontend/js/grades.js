'use strict';

const GradeCalculator = (() => {
    const halfPoints = Object.freeze({ A: 8, 'B+': 7, B: 6, 'C+': 5, C: 4, 'D+': 3, D: 2, F: 0 });
    const grades = Object.freeze([...Object.keys(halfPoints), 'S', 'U', 'W', 'I', 'M', 'X', 'P', 'O', 'V', 'ST', 'CS', 'CE', 'CT', 'CP']);
    const pending = new Set(['I', 'M', 'X', 'P']);
    const legacyRetake = new Set(['D+', 'D', 'F', 'U', 'W']);
    const isNumericGrade = grade => Object.hasOwn(halfPoints, grade);
    const termOrder = ({ academicYear, semester }) => academicYear * 3 + semester;
    const sameCourse = (first, second) => first.courseId === second.courseId || first.courseCode === second.courseCode;

    function creditUnits(value) {
        if (typeof value !== 'string' && typeof value !== 'number') return null;
        const match = /^(\d{1,3})(?:\.(\d{1,3}))?$/.exec(String(value).trim());
        return match ? Number(match[1]) * 1000 + Number((match[2] || '').padEnd(3, '0')) : null;
    }

    // Predicted grade fills a blank or pending actual grade; a final actual grade wins.
    const effectiveGrade = entry => !entry.actualGrade || pending.has(entry.actualGrade)
        ? entry.predictedGrade || entry.actualGrade : entry.actualGrade;

    function addCourse(entries, term, course) {
        if (entries.some(entry => termOrder(entry) === termOrder(term) && sameCourse(entry, course))) return null;
        return [...entries, { ...term, ...course, manualCredits: null, actualGrade: null, predictedGrade: null }];
    }

    function summarize(attempts) {
        let credits = 0;
        let weighted = 0;
        for (const { grade, units } of attempts) {
            if (!isNumericGrade(grade) || units === null) continue;
            credits += units;
            weighted += units * halfPoints[grade];
        }
        const denominator = credits * 2;
        return {
            credits: credits / 1000,
            value: denominator ? weighted / denominator : null,
            // The SUT Freshman Guide displays 17 / 11 as 1.54. Truncate only at display time.
            display: denominator ? (Math.floor(weighted * 100 / denominator) / 100).toFixed(2) : 'ยังไม่มีข้อมูล'
        };
    }

    function calculate(entries, term, admissionYear, predicted = false) {
        const attempts = entries.filter(entry => termOrder(entry) <= termOrder(term))
            .map(entry => ({
                ...entry,
                grade: predicted ? effectiveGrade(entry) : entry.actualGrade,
                units: creditUnits(entry.catalogCredits ?? entry.manualCredits)
            }))
            .sort((first, second) => termOrder(first) - termOrder(second));
        const semesterAttempts = attempts.filter(entry => termOrder(entry) === termOrder(term));
        const warnings = new Set();
        if (!admissionYear) warnings.add('admissionYear');
        if (admissionYear && admissionYear < 2546) warnings.add('olderPolicy');
        if (attempts.some(entry => isNumericGrade(entry.grade) && entry.units === null)) warnings.add('missingCredits');
        if (attempts.some(entry => isNumericGrade(entry.grade) && entry.catalogCredits === null && entry.units !== null)) warnings.add('manualCredits');
        if (attempts.some(entry => entry.grade === 'O')) warnings.add('specialGrade');

        // A record with the same Oracle ID or normalized code is the same course.
        // Merge groups if an older catalog identifier connects two saved groups.
        const groups = [];
        for (const entry of attempts) {
            const matches = groups.filter(group => group.some(previous => sameCourse(previous, entry)));
            const group = matches.shift();
            if (!group) {
                groups.push([entry]);
                continue;
            }
            for (const other of matches) {
                group.push(...other);
                groups.splice(groups.indexOf(other), 1);
            }
            group.push(entry);
        }

        const counted = [];
        for (const group of groups) {
            const completed = group.filter(entry => entry.grade && !pending.has(entry.grade))
                .sort((first, second) => termOrder(first) - termOrder(second));
            if (admissionYear >= 2566) {
                const numeric = completed.filter(entry => isNumericGrade(entry.grade));
                if (numeric.length && completed.some(entry => ['S', 'O'].includes(entry.grade))) warnings.add('mixedRetake');
                const best = numeric.reduce((selected, entry) =>
                    !selected || halfPoints[entry.grade] >= halfPoints[selected.grade] ? entry : selected, null);
                if (best) {
                    if (numeric.some(entry => entry.grade === best.grade && entry.units !== best.units)) {
                        warnings.add('retakeCreditTie');
                    }
                    counted.push(best);
                }
            } else {
                if (completed.slice(0, -1).some(entry => !legacyRetake.has(entry.grade))) warnings.add('legacyRetake');
                if (completed.length) counted.push(completed.at(-1));
            }
        }
        return {
            semester: summarize(semesterAttempts),
            cumulative: summarize(counted),
            terms: new Set(attempts.filter(entry => entry.grade).map(termOrder)).size,
            warnings: [...warnings],
            usesPrediction: predicted && attempts.some(entry => entry.predictedGrade && (!entry.actualGrade || pending.has(entry.actualGrade))),
            semesterUsesPrediction: predicted && semesterAttempts.some(entry => entry.predictedGrade && (!entry.actualGrade || pending.has(entry.actualGrade)))
        };
    }

    return { grades, creditUnits, addCourse, calculate, effectiveGrade };
})();

if (typeof module !== 'undefined') module.exports = GradeCalculator;
