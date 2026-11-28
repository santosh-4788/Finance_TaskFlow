import { describe, expect, it } from 'vitest';
import { describeRule, occurrenceDates, previewOccurrences, validateRule, type RecurrenceRule } from '../src/services/recurrence';

const rule = (over: Partial<RecurrenceRule>): RecurrenceRule => ({ frequency: 'DAILY', interval: 1, startDate: '2026-01-01', ...over });
const dates = (r: RecurrenceRule, until: string, from?: string) => occurrenceDates(r, { until, from });

describe('daily', () => {
  it('every day for a month yields one date per day', () => {
    const d = dates(rule({ startDate: '2026-03-01', endDate: '2026-03-31' }), '2027-01-01');
    expect(d).toHaveLength(31);
    expect(d[0]).toBe('2026-03-01');
    expect(d[30]).toBe('2026-03-31');
  });
  it('every N days', () => {
    expect(dates(rule({ interval: 3, startDate: '2026-01-01' }), '2026-01-13')).toEqual(['2026-01-01', '2026-01-04', '2026-01-07', '2026-01-10', '2026-01-13']);
  });
  it('respects maxOccurrences and counts from the start even when `from` skips ahead', () => {
    const r = rule({ maxOccurrences: 5, startDate: '2026-01-01' });
    expect(dates(r, '2026-12-31')).toHaveLength(5);
    expect(dates(r, '2026-12-31', '2026-01-04')).toEqual(['2026-01-04', '2026-01-05']); // occurrences 4 and 5 only
  });
  it('never emits past the until bound or the end date', () => {
    expect(dates(rule({ endDate: '2026-01-03' }), '2026-02-01')).toHaveLength(3);
    expect(dates(rule({}), '2026-01-02')).toHaveLength(2);
  });
});

describe('weekly', () => {
  it('multiple weekdays, in order', () => {
    // 2026-01-05 is a Monday. Mon/Wed/Fri.
    const d = dates(rule({ frequency: 'WEEKLY', byWeekday: [5, 1, 3], startDate: '2026-01-05' }), '2026-01-18');
    expect(d).toEqual(['2026-01-05', '2026-01-07', '2026-01-09', '2026-01-12', '2026-01-14', '2026-01-16']);
  });
  it('every 2 weeks anchors to the start week', () => {
    const d = dates(rule({ frequency: 'WEEKLY', interval: 2, byWeekday: [1], startDate: '2026-01-05' }), '2026-02-10');
    expect(d).toEqual(['2026-01-05', '2026-01-19', '2026-02-02']);
  });
  it('does not emit weekdays before the start date inside the first week', () => {
    // start Wed 2026-01-07, rule Mon+Wed -> Monday of that week is before the start
    expect(dates(rule({ frequency: 'WEEKLY', byWeekday: [1, 3], startDate: '2026-01-07' }), '2026-01-14')).toEqual(['2026-01-07', '2026-01-12', '2026-01-14']);
  });
  it('defaults to the weekday of the start date', () => {
    expect(dates(rule({ frequency: 'WEEKLY', startDate: '2026-01-07' }), '2026-01-22')).toEqual(['2026-01-07', '2026-01-14', '2026-01-21']);
  });
  it('handles Sunday (0) as the last day of the ISO week', () => {
    expect(dates(rule({ frequency: 'WEEKLY', byWeekday: [0, 1], startDate: '2026-01-05' }), '2026-01-12')).toEqual(['2026-01-05', '2026-01-11', '2026-01-12']);
  });
});

describe('monthly', () => {
  it('day 31 falls on the last day of shorter months, without drifting afterwards', () => {
    const d = dates(rule({ frequency: 'MONTHLY', monthDay: 31, startDate: '2026-01-31' }), '2026-06-30');
    expect(d).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30']);
  });
  it('day 30 in February: 28 in a common year, 29 in a leap year', () => {
    expect(dates(rule({ frequency: 'MONTHLY', monthDay: 30, startDate: '2027-01-30' }), '2027-03-01')).toEqual(['2027-01-30', '2027-02-28']);
    expect(dates(rule({ frequency: 'MONTHLY', monthDay: 30, startDate: '2028-01-30' }), '2028-03-01')).toEqual(['2028-01-30', '2028-02-29']);
  });
  it('-1 means the last day of each month', () => {
    expect(dates(rule({ frequency: 'MONTHLY', monthDay: -1, startDate: '2028-01-15' }), '2028-04-30')).toEqual(['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
  });
  it('every 3 months', () => {
    expect(dates(rule({ frequency: 'MONTHLY', interval: 3, monthDay: 15, startDate: '2026-01-15' }), '2026-12-31')).toEqual(['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
  });
  it('skips the first month if the chosen day has already passed', () => {
    expect(dates(rule({ frequency: 'MONTHLY', monthDay: 5, startDate: '2026-01-20' }), '2026-03-10')).toEqual(['2026-02-05', '2026-03-05']);
  });
  it('relative: 2nd Tuesday', () => {
    expect(dates(rule({ frequency: 'MONTHLY', monthNth: 2, monthWeekday: 2, startDate: '2026-01-01' }), '2026-03-31')).toEqual(['2026-01-13', '2026-02-10', '2026-03-10']);
  });
  it('relative: last Friday', () => {
    expect(dates(rule({ frequency: 'MONTHLY', monthNth: -1, monthWeekday: 5, startDate: '2026-01-01' }), '2026-03-31')).toEqual(['2026-01-30', '2026-02-27', '2026-03-27']);
  });
});

describe('yearly', () => {
  it('Feb 29 lands on Feb 28 in common years and Feb 29 in leap years', () => {
    const d = dates(rule({ frequency: 'YEARLY', yearMonth: 2, yearDay: 29, startDate: '2024-02-29' }), '2029-12-31');
    expect(d).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29', '2029-02-28']);
  });
  it('every 2 years', () => {
    expect(dates(rule({ frequency: 'YEARLY', interval: 2, startDate: '2026-07-04' }), '2032-12-31')).toEqual(['2026-07-04', '2028-07-04', '2030-07-04', '2032-07-04']);
  });
  it('starts the following year when this year\'s date has passed', () => {
    expect(dates(rule({ frequency: 'YEARLY', yearMonth: 3, yearDay: 1, startDate: '2026-06-01' }), '2028-12-31')).toEqual(['2027-03-01', '2028-03-01']);
  });
});

describe('validation, preview, safety', () => {
  it('rejects bad rules', () => {
    expect(validateRule(rule({ interval: 0 }))).not.toHaveLength(0);
    expect(validateRule(rule({ endDate: '2025-01-01' }))).not.toHaveLength(0);
    expect(validateRule(rule({ frequency: 'YEARLY', yearMonth: 4, yearDay: 31 }))).not.toHaveLength(0);
    expect(validateRule(rule({ frequency: 'MONTHLY', monthNth: 2 }))).not.toHaveLength(0);
    expect(validateRule(rule({ startDate: '2026-13-45' }))).not.toHaveLength(0);
    expect(() => occurrenceDates(rule({ interval: -1 }), { until: '2026-02-01' })).toThrow();
  });
  it('preview returns the next N dates and terminates for unbounded rules', () => {
    expect(previewOccurrences(rule({ startDate: '2026-01-01' }), 5)).toHaveLength(5);
    expect(previewOccurrences(rule({ frequency: 'YEARLY', startDate: '2026-01-01' }), 3)).toEqual(['2026-01-01', '2027-01-01', '2028-01-01']);
  });
  it('describes rules in words', () => {
    expect(describeRule(rule({}))).toBe('Every day');
    expect(describeRule(rule({ frequency: 'WEEKLY', byWeekday: [1, 3], interval: 2, startDate: '2026-01-05' }))).toBe('Every 2 weeks on Mon, Wed');
    expect(describeRule(rule({ frequency: 'MONTHLY', monthNth: 2, monthWeekday: 2 }))).toBe('Every month on the 2nd Tue');
  });
});
