import {
  evaluateRenderedPolicy,
  type PolicyReport,
  type RenderedPolicyInput,
  type ContentDigest,
} from 'timonel';

function example(input: RenderedPolicyInput): PolicyReport {
  const result = evaluateRenderedPolicy(input, { denyInlineSecretData: true });
  const digest: ContentDigest = result.renderDigest;
  void digest;
  // @ts-expect-error Policy evaluation needs explicit artifact and capability evidence.
  evaluateRenderedPolicy(input.renderedYaml);
  // @ts-expect-error No arbitrary policy identifiers or string options.
  evaluateRenderedPolicy(input, { denyInlineSecretData: 'yes' });
  // @ts-expect-error Report is immutable.
  result.documentCount = 0;
  return result;
}
void example;
