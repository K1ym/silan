import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteList, AutocompletePopup } from "./autocomplete.tsx";
export function DefaultAutocomplete() {
  return (
    <Autocomplete items={["个人阅读", "旅行规划", "课程资料"]}>
      <AutocompleteInput placeholder="搜索空间…" />
      <AutocompletePopup>
        <AutocompleteList>{(item: string) => <AutocompleteItem key={item} value={item}>{item}</AutocompleteItem>}</AutocompleteList>
      </AutocompletePopup>
    </Autocomplete>
  );
}
