import { Binding, ChartDefinition, Component, PortContract, Voyage } from 'timonel';

const chart = new ChartDefinition({
  kind: 'application',
  metadata: { name: 'worker', version: '1.0.0' },
});
const secret = new PortContract({
  name: 'secret',
  type: 'service.url',
  direction: 'output',
  sensitivity: 'secret',
  presence: 'required',
});
const publicOutput = new PortContract({
  name: 'url',
  type: 'service.url',
  direction: 'output',
  sensitivity: 'public',
  presence: 'required',
});
const optionalOutput = new PortContract({
  name: 'optional',
  type: 'service.url',
  direction: 'output',
  sensitivity: 'secret',
  presence: 'optional',
});
const secureInput = new PortContract({
  name: 'secure',
  type: 'service.url',
  direction: 'input',
  sensitivity: 'secret',
  presence: 'required',
});
const publicInput = new PortContract({
  name: 'url',
  type: 'service.url',
  direction: 'input',
  sensitivity: 'public',
  presence: 'required',
});
const optionalInput = new PortContract({
  name: 'optional',
  type: 'service.url',
  direction: 'input',
  sensitivity: 'secret',
  presence: 'optional',
});
const incompatible = new PortContract({
  name: 'db',
  type: 'database.url',
  direction: 'input',
  sensitivity: 'secret',
  presence: 'required',
});
const voyage = new Voyage('fleet');
const api = voyage.add(
  new Component({ id: 'api', chart, ports: [secret, publicOutput, optionalOutput] }),
);
const worker = voyage.add(
  new Component({
    id: 'worker',
    chart,
    ports: [secureInput, publicInput, optionalInput, incompatible],
  }),
);
const result: Binding = voyage.connect(api.endpoint(secret), worker.endpoint(secureInput));
void result;
voyage.connect(api.endpoint(publicOutput), worker.endpoint(publicInput));
voyage.connect(api.endpoint(optionalOutput), worker.endpoint(optionalInput));
// @ts-expect-error secret outputs cannot feed public inputs.
voyage.connect(api.endpoint(secret), worker.endpoint(publicInput));
// @ts-expect-error semantic type IDs must match.
voyage.connect(api.endpoint(secret), worker.endpoint(incompatible));
// @ts-expect-error optional outputs cannot satisfy required inputs.
voyage.connect(api.endpoint(optionalOutput), worker.endpoint(secureInput));
// @ts-expect-error input cannot be the producing endpoint.
voyage.connect(worker.endpoint(secureInput), api.endpoint(secret));
// @ts-expect-error output cannot be a destination.
voyage.connect(api.endpoint(secret), api.endpoint(publicOutput));
// @ts-expect-error immutable declared metadata.
secret.sensitivity = 'public';
// @ts-expect-error bindings are immutable snapshots.
voyage.bindings.push(result);
// @ts-expect-error direct binding creation enforces sensitivity too.
Binding.create({ componentId: 'api', port: secret }, { componentId: 'worker', port: publicInput });
