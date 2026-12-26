import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "./input-group.tsx";
export function DefaultInputGroup() {
  return (
    <InputGroup>
      <InputGroupAddon><InputGroupText>https://</InputGroupText></InputGroupAddon>
      <InputGroupInput placeholder="example.com" />
    </InputGroup>
  );
}
