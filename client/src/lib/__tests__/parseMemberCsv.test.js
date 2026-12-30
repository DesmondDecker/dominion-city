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
    it('converts Excel date cells and parses supported member fields', () => {
      const result = parseMemberExcelRows([
        ['First Name', 'Last Name', 'Email', 'Date of Birth', 'Address', 'Occupation'],
        ['Ada', 'Lovelace', 'ada@example.com', new Date('1815-12-10T00:00:00.000Z'), '12 Example Street', 'Mathematician'],
        ['Grace', 'Hopper', '', 25569, '', 'Computer scientist'],
      ]);

      expect(result.errors).toEqual([]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]).toMatchObject({
        firstName: 'Ada',
        lastName: 'Lovelace',
        dateOfBirth: '1815-12-10',
        occupation: 'Mathematician',
      });
      expect(result.rows[1]).toMatchObject({
        firstName: 'Grace',
        dateOfBirth: '1970-01-01',
      });
    });

    it('rejects empty workbooks and validates row data', () => {
      expect(() => parseMemberExcelRows([])).toThrow(/header row/);
      const result = parseMemberExcelRows([
        ['firstName', 'lastName', 'dateOfBirth'],
        ['Invalid', 'Date', 99_999_999],
      ]);
      expect(result.rows).toHaveLength(0);
      expect(result.errors[0]).toMatch(/valid YYYY-MM-DD/);
    });
  });

  it('reports invalid rows and missing required headers', () => {
    const result = parseMemberCsv('firstName,lastName,status\nAda,Lovelace,unknown\n,NoName,member\n');
    expect(result.rows).toHaveLength(0);
    expect(result.errors).toHaveLength(2);
    expect(() => parseMemberCsv('name,phone\nAda,123\n')).toThrow(/headers must include/);
    const invalidDate = parseMemberCsv('firstName,lastName,dateOfBirth\nAda,Lovelace,1815-02-31\n');
    expect(invalidDate.rows).toHaveLength(0);
    expect(invalidDate.errors[0]).toMatch(/valid YYYY-MM-DD/);
  });

  it('provides a template with the import fields', () => {
    expect(memberCsvTemplate()).toContain('firstName,lastName,phone,email,status,dateOfBirth,address,occupation');
  });
});
