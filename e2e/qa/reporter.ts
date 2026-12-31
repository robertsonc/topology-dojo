import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

// Only static test names and outcomes. Request errors may contain headers.
export default class QaReporter implements Reporter {
  printsToStdio() {
    return true;
  }
  onTestEnd(test: TestCase, result: TestResult) {
    console.log(test.title, result.status);
  }
  onError() {
    console.error('Authenticated staging QA failed outside the test.');
  }
}
