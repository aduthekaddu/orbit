export const echoDescription: string;
export const echoSchema: {
  type: "object";
  properties: { text: { type: "string"; maxLength: number } };
  required: ["text"];
  additionalProperties: false;
};
