import { describe, expect, it } from 'vitest';
import { memberCsvTemplate, parseMemberCsv } from '../parseMemberCsv';
import { parseMemberExcelRows } from '../parseMemberExcel';

describe('parseMemberCsv', () => {
  it('parses quoted commas, escaped quotes, and supported headers', () => {
    const result = parseMemberCsv(
      'First Name,Last Name,Email,Date of Birth,Address,Occupation\r\n' +
      '"Ada, B.",Lovelace,ADA@example.com,1815-12-10,"12 Main St, Apt 2","Math ""pioneer"""\r\n'
    );

    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([{
      status: 'member',
      firstName: 'Ada, B.',
      lastName: 'Lovelace',
      email: 'ADA@example.com',
      dateOfBirth: '1815-12-10',
      address: '12 Main St, Apt 2',
      occupation: 'Math "pioneer"',
      sourceLine: 2,
      clientOperationId: expect.any(String),
    }]);
  });

  describe('parseMemberExcelRows', () => {
    it('maps the attached workbook format, including spacer columns and day-first text dates', () => {
      const result = parseMemberExcelRows([
        ['NAME', '', 'ADDRESS', '', '', 'PHONE NUMBER', '', '', 'DATE OF BIRTH', '', '', 'PROFESSION'],
        ['Ada Augusta Lovelace', '', '12 Example Street', '', '', '555-0101', '', '', '23/06/1815', '', '', 'Mathematician'],
        ['Grace Hopper', '', '1 Example Road', '', '', '555-0102', '', '', new Date('1906-12-09T00:00:00.000Z'), '', '', 'Computer scientist'],
      ]);

      expect(result.errors).toEqual([]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]).toMatchObject({
        firstName: 'Ada',
        lastName: 'Augusta Lovelace',
        address: '12 Example Street',
        phone: '555-0101',
        dateOfBirth: '1815-06-23',
        occupation: 'Mathematician',
      });
      expect(result.rows[0]).not.toHaveProperty('fullName');
      expect(result.rows[1]).toMatchObject({
        firstName: 'Grace',
        lastName: 'Hopper',
        dateOfBirth: '1906-12-09',
      });
    });

    it('reports unrecognized DOB text as a warning and rejects invalid calendar dates', () => {
      expect(() => parseMemberExcelRows([])).toThrow(/header row/);
      const warning = parseMemberExcelRows([
        ['NAME', 'DATE OF BIRTH'],
        ['Ada Lovelace', 'Not provided'],
      ]);
      expect(warning.rows).toHaveLength(1);
      expect(warning.rows[0].dateOfBirth).toBe('');
      expect(warning.warnings[0]).toMatch(/Row 2/);

      const invalid = parseMemberExcelRows([
        ['firstName', 'lastName', 'dateOfBirth'],
        ['Invalid', 'Date', '31/02/2000'],
      ]);
      expect(invalid.rows).toHaveLength(0);
      expect(invalid.errors[0]).toMatch(/valid YYYY-MM-DD/);
    });
  });

  it('reports invalid rows and missing required headers', () => {
    const result = parseMemberCsv('firstName,lastName,status\nAda,Lovelace,unknown\n,NoName,member\n');
    expect(result.rows).toHaveLength(0);
    expect(result.errors).toHaveLength(2);
    expect(() => parseMemberCsv('phone,email\n123,ada@example.com\n')).toThrow(/headers must include/);
    const invalidDate = parseMemberCsv('firstName,lastName,dateOfBirth\nAda,Lovelace,1815-02-31\n');
    expect(invalidDate.rows).toHaveLength(0);
    expect(invalidDate.errors[0]).toMatch(/valid YYYY-MM-DD/);
  });

  it('provides a template with the import fields', () => {
    expect(memberCsvTemplate()).toContain('firstName,lastName,phone,email,status,dateOfBirth,address,occupation');
  });
});
