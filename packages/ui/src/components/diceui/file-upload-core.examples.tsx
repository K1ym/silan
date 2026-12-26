import { FileUpload, FileUploadDropzone, FileUploadTrigger } from "./file-upload-core.tsx";
export function DefaultFileUpload() {
  return (
    <FileUpload>
      <FileUploadDropzone>
        <FileUploadTrigger>选择本地文件</FileUploadTrigger>
      </FileUploadDropzone>
    </FileUpload>
  );
}
