import { describe, expect, it } from 'vitest';
import { memberCsvTemplate, parseMemberCsv } from '../parseMemberCsv';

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
