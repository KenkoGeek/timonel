import { ApiObject } from 'cdk8s';
import type { Construct } from 'constructs';
import { ValueSchema } from 'timonel';

export interface WidgetProps {
  readonly replicas: number;
  readonly message: string;
}

export class Widget extends ApiObject {
  constructor(scope: Construct, id: string, props: WidgetProps) {
    super(scope, id, {
      apiVersion: 'widgets.example.org/v1',
      kind: 'Widget',
      metadata: { name: id },
      spec: props,
    });
  }

  override toJson(): unknown {
    return super.toJson();
  }
}

export const widgetOptions = {
  apiVersion: 'widgets.example.org/v1',
  kind: 'Widget',
  schema: ValueSchema.read(
    Buffer.from(
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        required: ['apiVersion', 'kind', 'metadata', 'spec'],
        properties: {
          apiVersion: { type: 'string', const: 'widgets.example.org/v1' },
          kind: { type: 'string', const: 'Widget' },
          metadata: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              name: { type: 'string' },
              namespace: { type: 'string' },
              labels: { type: 'object', additionalProperties: { type: 'string' } },
            },
          },
          spec: {
            type: 'object',
            additionalProperties: false,
            required: ['replicas', 'message'],
            properties: { replicas: { type: 'integer', minimum: 0 }, message: { type: 'string' } },
          },
        },
      }),
    ),
  ),
};
