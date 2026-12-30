module.exports = {
  testEnvironment: 'node',
  globalSetup: './functions/__tests__/globalSetup.js',
  globalTeardown: './functions/__tests__/globalTeardown.js',
  testMatch: ['<rootDir>/functions/__tests__/**/*.test.js'],
  testTimeout: 20000, // mongodb-memory-server's first boot can be slow
};
