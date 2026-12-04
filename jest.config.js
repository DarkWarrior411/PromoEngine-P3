export default {
  testEnvironment: 'node',
  transform: {},
  projects: [
    { displayName: 'units', testEnvironment: 'node', transform: {}, testMatch: ['<rootDir>/tests/units/**/*.test.js'] },
    {
      displayName: 'integration', testEnvironment: 'node', transform: {},
      testMatch: ['<rootDir>/tests/integration/**/*.test.js'],
      globalSetup: '<rootDir>/tests/integration/setup/global-setup.js',
      globalTeardown: '<rootDir>/tests/integration/setup/global-teardown.js',
    },
    {
      displayName: 'functional', testEnvironment: 'node', transform: {},
      testMatch: ['<rootDir>/tests/functional/**/*.test.js'],
      globalSetup: '<rootDir>/tests/integration/setup/global-setup.js',
      globalTeardown: '<rootDir>/tests/integration/setup/global-teardown.js',
    },
  ],
};
