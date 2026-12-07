import { takeContractViolations } from '../helpers/apiContract';

/**
 * A test whose server answered against docs/api/openapi.yaml fails (#785): the answers are checked inside the test
 * servers (listenOnLoopback), and a throw there reaches no test, so the broken ones are read here, after each test.
 */
afterEach(() => {
  const violations = takeContractViolations();
  if (violations.length > 0) throw new Error(violations.join('\n\n'));
});
