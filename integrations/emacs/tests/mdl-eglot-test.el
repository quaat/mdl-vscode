;;; mdl-eglot-test.el --- Optional Eglot + mdl-language-server tests  -*- lexical-binding: t; -*-

;; SPDX-License-Identifier: MIT-0

;;; Commentary:

;; Skipped unless Eglot is installed.  Uses the language server bundled in this
;; checkout (packages/mdl-language-server/dist/server.js) unless
;; MDL_LANGUAGE_SERVER_PROGRAM is set.

;;; Code:

(require 'ert)
(require 'mdl-mode)

(defconst mdl-eglot-test--server
  (or (getenv "MDL_LANGUAGE_SERVER_PROGRAM")
      (expand-file-name "../../../packages/mdl-language-server/dist/server.js"
                        (file-name-directory (or load-file-name buffer-file-name)))))

(defun mdl-eglot-test--wait (pred timeout what)
  (let ((deadline (+ (float-time) timeout)))
    (while (and (not (funcall pred)) (< (float-time) deadline))
      (accept-process-output nil 0.1))
    (or (funcall pred) (error "Timed out waiting for %s" what))))

(ert-deftest mdl-eglot-language-server-diagnostics-hover-and-completion ()
  (unless (require 'eglot nil t) (ert-skip "Eglot is not installed"))
  (unless (file-executable-p mdl-eglot-test--server) (ert-skip "language server not built"))
  (let* ((dir (file-name-as-directory (make-temp-file "mdl-eglot-test-" t)))
         (file (expand-file-name "lsp.mud" dir))
         (mdl-language-server-program mdl-eglot-test--server)
         (mdl-eglot-auto-start nil)
         (eglot-sync-connect t)
         buf)
    (unwind-protect
        (progn
          (with-temp-file file
            (insert "<DEFINE SQUARE (N) <* .N .N>>\n<SETG X <SQUARE 3>>\n<FOO\n"))
          ;; Flymake defers checks for buffers that are not displayed.
          (setq buf (find-file file))
          (with-current-buffer buf
            (should (mdl-eglot-setup))
            (should (equal (alist-get 'mdl-mode eglot-server-programs)
                           (list mdl-eglot-test--server "--stdio")))
            ;; `eglot-ensure' defers to the interactive command loop, which does
            ;; not run in batch mode: connect explicitly with the same contact.
            (apply #'eglot (eglot--guess-contact))
            (mdl-eglot-test--wait #'eglot-current-server 30 "Eglot connection")
            (let ((server (eglot-current-server)))
              (should (eglot--server-capable :hoverProvider))
              (should (eglot--server-capable :definitionProvider))
              ;; Diagnostics: the unclosed <FOO is reported by the server.
              (mdl-eglot-test--wait (lambda () (flymake-diagnostics)) 30 "diagnostics")
              (should (cl-some (lambda (d) (string-match-p "Unclosed" (flymake-diagnostic-text d)))
                               (flymake-diagnostics)))
              ;; Hover over SETG returns documentation.
              (let ((hover (jsonrpc-request server :textDocument/hover
                                            (list :textDocument (eglot--TextDocumentIdentifier)
                                                  :position (list :line 1 :character 2)))))
                (should hover)
                (should (string-match-p "SETG" (format "%S" hover))))
              ;; Completion offers the user-defined SQUARE.
              (let ((items (jsonrpc-request server :textDocument/completion
                                            (list :textDocument (eglot--TextDocumentIdentifier)
                                                  :position (list :line 1 :character 10)))))
                (should (string-match-p "SQUARE" (format "%S" items))))
              (eglot-shutdown server))))
      (when (buffer-live-p buf)
        (with-current-buffer buf (set-buffer-modified-p nil))
        (kill-buffer buf))
      (delete-directory dir t))))

(provide 'mdl-eglot-test)
;;; mdl-eglot-test.el ends here
