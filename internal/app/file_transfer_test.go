package app

import "testing"

func TestFileUploadBudgetAndValidation(t *testing.T) {
	var upload fileUpload
	clipboard := map[string]int{"2": 64}
	for _, args := range [][]string{
		{"file", "2", uploadMIME + "3", "valid.txt"},
		{"file", "01", uploadMIME + "3", "valid.txt"},
		{"file", "3", uploadMIME + "2147483649", "valid.txt"},
		{"file", "3", uploadMIME + "3", "folder/file.txt"},
		{"file", "3", uploadMIME + "3", "COM¹.txt"},
	} {
		if upload.begin(args, clipboard) {
			t.Fatalf("accepted invalid upload: %v", args)
		}
	}
	if !upload.begin([]string{"file", "3", uploadMIME + "3", "中文.txt"}, clipboard) {
		t.Fatal("valid upload rejected")
	}
	if upload.consume("YWJjZA==") || upload.consume("???") || !upload.consume("YWJj") || upload.consume("ZA==") {
		t.Fatal("file size or base64 validation did not enforce the declared length")
	}
}
