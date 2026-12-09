;;; mdl-mode.el --- Major mode for MDL (Muddle) source  -*- lexical-binding: t; -*-

;; Copyright (C) 2026 mdl-vscode contributors
;; SPDX-License-Identifier: MIT-0

;; Author: mdl-vscode contributors
;; Version: 0.7.1
;; Package-Requires: ((emacs "27.1"))
;; Keywords: languages, lisp
;; URL: https://github.com/quaat/mdl-vscode

;;; Commentary:

;; `mdl-mode' edits historical MDL (`.mud', `.mdl') and `#lang mdl' sources.
;;
;; MDL is not Common Lisp, so this mode defines its own syntax rules:
;;
;; - `<...>' FORMs, `(...)' LISTs, `[...]' VECTORs and `{...}' templates are
;;   all bracket pairs.
;; - `;' is not a line comment: it comments out the *next MDL object*
;;   (`;"text"', `;<FORM ...>').  Each such object is marked as a comment with
;;   `syntax-propertize', so highlighting and sexp motion skip it.
;; - `\' escapes the next character (in strings and atoms); `!\X' is a
;;   CHARACTER literal, so `!\"', `!\>' and `!\;' are not delimiters.
;; - `'' (quote), `!' (segment), `%' (read-time evaluation) and `#' (type
;;   prefix) are prefixes; `.X' and `,X' are local and global value
;;   references.
;;
;; Indentation is conservative: it only changes leading whitespace of lines
;; that do not start inside a string or comment, so it can never change the
;; meaning of a program.
;;
;; Interactive evaluation is provided by `inferior-mdl-mode' (`mdl-repl'),
;; which talks to MDL-Racket through the standalone `mdl-repl' CLI.

;;; Code:

(require 'subr-x)

(declare-function eglot-ensure "eglot" ())
(defvar eglot-server-programs)

(defgroup mdl nil
  "MDL (Muddle) language support."
  :group 'languages
  :prefix "mdl-")

(defcustom mdl-indent-offset 2
  "Indentation of the body of MDL FORMs such as DEFINE, PROG and REPEAT."
  :type 'integer
  :safe #'integerp)

(defcustom mdl-body-forms
  '("DEFINE" "DEFMAC" "DEFINE-TEST" "DEFTEST" "FUNCTION" "PROG" "REPEAT"
    "BIND" "MAPF" "MAPR" "UNWIND" "PACKAGE" "ENDPACKAGE")
  "FORM operators whose arguments are indented as a body.
Arguments of other FORMs are aligned with the first argument."
  :type '(repeat string))

(defcustom mdl-language-server-program "mdl-language-server"
  "Command (or absolute path) of the MDL language server, used by Eglot."
  :type 'string)

(defcustom mdl-eglot-auto-start nil
  "When non-nil, start Eglot automatically in `mdl-mode' buffers.
Only takes effect when Eglot is installed and the language server is found."
  :type 'boolean)

(defface mdl-local-value-face
  '((t :inherit font-lock-variable-name-face))
  "Face for local value references such as .X.")

(defface mdl-global-value-face
  '((t :inherit font-lock-constant-face))
  "Face for global value references such as ,X.")

(defface mdl-prefix-face
  '((t :inherit font-lock-preprocessor-face))
  "Face for segment `!', read-time `%' and `#lang' lines.")

;;;; Syntax

(defvar mdl-mode-syntax-table
  (let ((st (make-syntax-table)))
    ;; Atom constituents: every printing ASCII character by default ...
    (let ((c ?!))
      (while (<= c ?~)
        (modify-syntax-entry c "_" st)
        (setq c (1+ c))))
    (modify-syntax-entry '(?0 . ?9) "w" st)
    (modify-syntax-entry '(?A . ?Z) "w" st)
    (modify-syntax-entry '(?a . ?z) "w" st)
    ;; ... except brackets, strings, escapes, prefixes and whitespace.
    (modify-syntax-entry ?< "(>" st)
    (modify-syntax-entry ?> ")<" st)
    (modify-syntax-entry ?\( "()" st)
    (modify-syntax-entry ?\) ")(" st)
    (modify-syntax-entry ?\[ "(]" st)
    (modify-syntax-entry ?\] ")[" st)
    (modify-syntax-entry ?{ "(}" st)
    (modify-syntax-entry ?} "){" st)
    (modify-syntax-entry ?\" "\"" st)
    (modify-syntax-entry ?\\ "\\" st)
    (modify-syntax-entry ?\' "'" st)
    (modify-syntax-entry ?! "'" st)
    (modify-syntax-entry ?% "'" st)
    (modify-syntax-entry ?# "'" st)
    (modify-syntax-entry ?. "_ p" st)
    (modify-syntax-entry ?, "_ p" st)
    ;; `;' is handled by `mdl-syntax-propertize' (it comments the next object).
    (modify-syntax-entry ?\; "." st)
    (dolist (ws '(?\s ?\t ?\n ?\r ?\f ?\v))
      (modify-syntax-entry ws " " st))
    st)
  "Syntax table for `mdl-mode'.")

(defun mdl--escaped-p (pos)
  "Return non-nil if the character at POS is escaped by an odd run of `\\'."
  (let ((n 0))
    (while (and (> pos (point-min)) (eq (char-before pos) ?\\))
      (setq n (1+ n)
            pos (1- pos)))
    (= (% n 2) 1)))

;; The object commented by `;' is found with the same rules as the shared
;; parser (`@mdl-tools/syntax'): prefixes (' ! % . ,) and `#TYPE' belong to
;; the object they precede, and a `;' inside that position comments its own
;; object first, so `; ;"x" <FOO>' comments both "x" and <FOO>.

(defun mdl--object-end (pos)
  "Return the end of the MDL object that starts at or after POS, or nil.
Signals an error on pathological nesting; callers catch it."
  (save-excursion
    (goto-char pos)
    (let (result done)
      (while (not done)
        (skip-syntax-forward " ")
        (let ((c (char-after)))
          (cond
           ((or (null c) (memq (char-syntax c) '(?\)))) ; end or closer: no object
            (setq done t))
           ((eq c ?\;)                 ; a comment: skip it, keep looking
            (let ((e (mdl--object-end (1+ (point)))))
              (if e (goto-char e) (setq done t))))
           ((and (eq c ?!) (eq (char-after (1+ (point))) ?\\)) ; !\X CHARACTER
            (setq result (min (point-max) (+ (point) 3)) done t))
           ((eq c ?#)                   ; #TYPE object
            (forward-char 1)
            (skip-syntax-forward "w_\\"))
           ((memq c '(?\' ?! ?% ?. ?,)) ; prefix: the object follows
            (forward-char 1))
           (t
            (setq result (condition-case nil
                             (progn (forward-sexp 1) (point))
                           (scan-error nil))
                  done t)))))
      result)))

(defun mdl--comment-object-end (start)
  "Return the end of the MDL object commented by the `;' at START, or nil."
  (condition-case nil
      (mdl--object-end (1+ start))
    (error nil)))

(defun mdl--syntax-propertize-extend-region (start end)
  "Extend the region START..END back to the `;' of a comment containing START.
Otherwise an edit inside a multi-line MDL comment would be re-scanned
without the `;' that opened it."
  ;; Text before START is already propertized; do not re-enter
  ;; `syntax-propertize' (which runs this function) from `syntax-ppss'.
  (let ((ppss (let ((syntax-propertize-function nil))
                (save-excursion (syntax-ppss start)))))
    (when (and (nth 4 ppss) (nth 8 ppss) (< (nth 8 ppss) start))
      (cons (nth 8 ppss) end))))

(defun mdl-syntax-propertize (start end)
  "Mark MDL `;'-comments between START and END as generic comments."
  (goto-char start)
  (while (and (< (point) end) (search-forward ";" end t))
    (let* ((semi (1- (point)))
           (ppss (save-excursion (syntax-ppss semi))))
      (unless (or (nth 3 ppss) (nth 4 ppss) (mdl--escaped-p semi))
        (let ((obj-end (mdl--comment-object-end semi)))
          (put-text-property semi (1+ semi) 'syntax-table (string-to-syntax "!"))
          (when obj-end
            (put-text-property (1- obj-end) obj-end
                               'syntax-table (string-to-syntax "!"))
            (goto-char obj-end)))))))

;;;; Font lock

(defconst mdl--atom-re "\\(?:\\sw\\|\\s_\\|\\\\.\\)+"
  "Regexp matching an MDL atom (including escaped characters).")

(defconst mdl--special-forms
  '("COND" "PROG" "REPEAT" "RETURN" "AGAIN" "AND" "OR" "NOT" "BIND"
    "FUNCTION" "SET" "SETG" "GDECL" "DECL" "MANIFEST" "MAPF" "MAPR" "MAPLEAVE"
    "MAPRET" "MAPSTOP" "QUOTE" "EVAL" "APPLY" "FLOAD" "USE" "PACKAGE"
    "ENDPACKAGE" "ENTRY" "BLOCK" "ENDBLOCK" "CASE" "ERROR" "ERRET" "QUIT"
    "UNWIND" "LVAL" "GVAL" "ASSIGNED?" "GASSIGNED?" "BOUND?")
  "MDL FORM operators highlighted as keywords.")

(defconst mdl--argument-keywords
  '("AUX" "EXTRA" "OPTIONAL" "OPT" "ARGS" "TUPLE" "NAME" "ACT" "BIND" "CALL"
    "QUOTE")
  "Quoted argument-list keywords such as \"AUX\".")

(defconst mdl-font-lock-keywords
  `(;; #lang line
    ("\\`#lang[ \t]+.*$" 0 'mdl-prefix-face t)
    ;; Definitions: <DEFINE NAME ...>, <DEFMAC NAME ...>
    (,(concat "<[ \t\n]*\\(DEFINE\\|DEFMAC\\|DEFINE-TEST\\|DEFTEST\\)\\_>[ \t\n]+\\("
              mdl--atom-re "\\)")
     (1 font-lock-keyword-face)
     (2 font-lock-function-name-face))
    ;; Global definitions: <SETG NAME ...>, <GDECL ...>, <MANIFEST ...>
    (,(concat "<[ \t\n]*\\(SETG\\|GDECL\\|MSETG\\|CONSTANT\\)\\_>[ \t\n]+\\("
              mdl--atom-re "\\)")
     (1 font-lock-keyword-face)
     (2 font-lock-variable-name-face))
    ;; Other special forms in operator position
    (,(concat "<[ \t\n]*\\(" (regexp-opt mdl--special-forms) "\\)\\_>")
     1 font-lock-keyword-face)
    ;; "AUX", "OPTIONAL", ... argument-list keywords
    (,(concat "\"" (regexp-opt mdl--argument-keywords) "\"")
     0 font-lock-builtin-face t)
    ;; Local (.X) and global (,X) value references
    (,(concat "\\(?:^\\|[^[:alnum:]\\\\]\\)\\(\\.\\)\\(" mdl--atom-re "\\)")
     (2 'mdl-local-value-face))
    (,(concat "\\(,\\)\\(" mdl--atom-re "\\)")
     (2 'mdl-global-value-face))
    ;; Type prefixes: #FIX 3, #DECL (...)
    (,(concat "#\\(" mdl--atom-re "\\)") 0 font-lock-type-face)
    ;; CHARACTER literals: !\X
    ("!\\\\." 0 font-lock-string-face)
    ;; Segments (!<, !., !,) and read-time evaluation (%)
    ("!\\(?:[<.,[]\\)" 0 'mdl-prefix-face)
    ("%" 0 'mdl-prefix-face))
  "Font-lock keywords for `mdl-mode'.")

;;;; Indentation

(defun mdl--operator-at (open)
  "Return the upcased operator name of the FORM opened at OPEN, or nil."
  (save-excursion
    (goto-char (1+ open))
    (skip-syntax-forward " ")
    (when (looking-at mdl--atom-re)
      (upcase (match-string-no-properties 0)))))

(defun mdl--first-argument-column (open)
  "Column of the first argument after the operator of the bracket at OPEN.
Return nil when the first argument is not on the same line as OPEN."
  (save-excursion
    (let ((line (line-number-at-pos open)))
      (goto-char (1+ open))
      (condition-case nil
          (progn
            (forward-sexp 1)
            (skip-syntax-forward " " (line-end-position))
            (when (and (= (line-number-at-pos) line)
                       (not (eolp))
                       (not (memq (char-syntax (char-after)) '(?\)))))
              (current-column)))
        (scan-error nil)))))

(defun mdl-calculate-indent ()
  "Return the indentation column for the current line, or nil to leave it."
  (save-excursion
    (beginning-of-line)
    (let ((ppss (syntax-ppss)))
      (cond
       ((or (nth 3 ppss) (nth 4 ppss)) nil) ; inside a string or comment
       ((= (nth 0 ppss) 0) 0)
       (t
        (let* ((open (nth 1 ppss))
               (open-col (save-excursion (goto-char open) (current-column))))
          (if (eq (char-after open) ?<)
              (let ((op (mdl--operator-at open)))
                (if (and op (member op mdl-body-forms))
                    (+ open-col mdl-indent-offset)
                  (or (mdl--first-argument-column open)
                      (+ open-col mdl-indent-offset))))
            ;; Data structures: align with the first element.
            (save-excursion
              (goto-char (1+ open))
              (skip-syntax-forward " " (line-end-position))
              (if (eolp) (1+ open-col) (current-column))))))))))

(defun mdl-indent-line ()
  "Indent the current MDL line conservatively.
Lines starting inside a string or comment are never changed."
  (interactive)
  (let ((target (mdl-calculate-indent))
        (offset (- (current-column) (current-indentation))))
    (when target
      (indent-line-to target)
      (when (> offset 0) (move-to-column (+ target offset))))))

;;;; Comments

(defun mdl-comment-region (beg end &optional _arg)
  "Comment the region BEG..END as one MDL string comment `;\"...\"'.
Refuses regions containing `\"' or `\\' because wrapping them would change
how the text is read."
  (let ((text (buffer-substring-no-properties beg end)))
    (when (string-match-p "[\"\\\\]" text)
      (user-error "MDL has no line comments; region contains \" or \\, comment objects with `;' manually"))
    (save-excursion
      (goto-char end)
      (insert "\"")
      (goto-char beg)
      (insert ";\""))))

(defun mdl-uncomment-region (beg end &optional _arg)
  "Remove a `;\"...\"' comment that spans exactly BEG..END."
  (let ((text (buffer-substring-no-properties beg end)))
    (unless (string-match "\\`[ \t\n]*;\"\\([^\"\\\\]*\\)\"[ \t\n]*\\'" text)
      (user-error "Region is not a single ;\"...\" comment"))
    (save-excursion
      (goto-char beg)
      (delete-region beg end)
      (insert (match-string 1 text)))))

;;;; Mode

(defun mdl-lang-module-p ()
  "Return non-nil if the current buffer is a `#lang mdl' module."
  (save-excursion
    (save-restriction
      (widen)
      (goto-char (point-min))
      (looking-at-p "[ \t]*#lang[ \t]+mdl\\(?:[ \t\n]\\|\\'\\)"))))

(defvar mdl-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-c C-z") #'mdl-repl)
    (define-key map (kbd "C-c C-r") #'mdl-eval-region)
    (define-key map (kbd "C-M-x") #'mdl-eval-defun)
    (define-key map (kbd "C-x C-e") #'mdl-eval-last-form)
    (define-key map (kbd "C-c C-e") #'mdl-eval-last-form)
    (define-key map (kbd "C-c C-b") #'mdl-eval-buffer)
    (define-key map (kbd "C-c C-l") #'mdl-load-file)
    (define-key map (kbd "C-c C-c") #'mdl-interrupt)
    (define-key map (kbd "C-c C-k") #'mdl-reset-repl)
    (define-key map (kbd "C-c C-q") #'mdl-stop-repl)
    (define-key map (kbd "C-c C-x") #'mdl-run-file)
    map)
  "Keymap for `mdl-mode'.")

(easy-menu-define mdl-mode-menu mdl-mode-map
  "Menu for `mdl-mode'."
  '("MDL"
    ["Start/Switch to REPL" mdl-repl]
    "---"
    ["Evaluate Top-Level Form" mdl-eval-defun]
    ["Evaluate Preceding Form" mdl-eval-last-form]
    ["Evaluate Region" mdl-eval-region :active (use-region-p)]
    ["Evaluate Buffer" mdl-eval-buffer]
    ["Load File into REPL" mdl-load-file]
    ["Run #lang mdl File" mdl-run-file]
    "---"
    ["Interrupt Evaluation" mdl-interrupt]
    ["Reset REPL" mdl-reset-repl]
    ["Stop REPL" mdl-stop-repl]))

;;;###autoload
(define-derived-mode mdl-mode prog-mode "MDL"
  "Major mode for editing MDL (Muddle) source code.

Evaluation commands send code to a per-project MDL listener (see
`mdl-repl').  \\<mdl-mode-map>
\\[mdl-repl] start/switch to the REPL, \\[mdl-eval-defun] evaluate the
top-level form, \\[mdl-eval-last-form] evaluate the preceding form,
\\[mdl-eval-region] evaluate the region, \\[mdl-eval-buffer] evaluate the
buffer, \\[mdl-load-file] load the file, \\[mdl-interrupt] interrupt,
\\[mdl-reset-repl] reset the session.

\\{mdl-mode-map}"
  :syntax-table mdl-mode-syntax-table
  (setq-local syntax-propertize-function #'mdl-syntax-propertize)
  (add-hook 'syntax-propertize-extend-region-functions
            #'mdl--syntax-propertize-extend-region nil t)
  (setq-local parse-sexp-ignore-comments t)
  (setq-local font-lock-defaults '(mdl-font-lock-keywords nil t))
  (setq-local indent-line-function #'mdl-indent-line)
  (setq-local comment-start ";\"")
  (setq-local comment-end "\"")
  (setq-local comment-start-skip ";+\"?[ \t]*")
  (setq-local comment-end-skip "[ \t]*\"")
  (setq-local comment-region-function #'mdl-comment-region)
  (setq-local uncomment-region-function #'mdl-uncomment-region)
  (setq-local comment-use-syntax nil)
  (when mdl-eglot-auto-start
    (mdl-eglot-maybe-start)))

;;;; Optional Eglot (LSP) integration

(defun mdl--language-server-command ()
  "Return the language server command list, or nil if it is not installed."
  (let ((exe (if (file-name-absolute-p mdl-language-server-program)
                 (and (file-executable-p mdl-language-server-program)
                      mdl-language-server-program)
               (executable-find mdl-language-server-program))))
    (and exe (list exe "--stdio"))))

;;;###autoload
(defun mdl-eglot-setup ()
  "Register the MDL language server with Eglot, if Eglot is available.
Returns non-nil on success.  Never signals an error."
  (condition-case err
      (when (and (or (featurep 'eglot) (require 'eglot nil t))
                 (boundp 'eglot-server-programs))
        (let ((cmd (mdl--language-server-command)))
          (when cmd
            (setf (alist-get 'mdl-mode eglot-server-programs nil nil #'equal) cmd)
            t)))
    (error (message "mdl-mode: Eglot setup failed: %s" (error-message-string err))
           nil)))

(defun mdl-eglot-maybe-start ()
  "Start Eglot in the current buffer if Eglot and the language server exist."
  (when (and (mdl-eglot-setup) (fboundp 'eglot-ensure))
    (condition-case err
        (eglot-ensure)
      (error (message "mdl-mode: could not start Eglot: %s" (error-message-string err))))))

;;;###autoload
(add-to-list 'auto-mode-alist '("\\.\\(?:mud\\|mdl\\)\\'" . mdl-mode))
;;;###autoload
(add-to-list 'magic-mode-alist '("\\`[ \t]*#lang[ \t]+mdl\\(?:[ \t\n]\\|\\'\\)" . mdl-mode))

;; Evaluation commands live in inferior-mdl-mode.el.
(autoload 'mdl-repl "inferior-mdl-mode" nil t)
(autoload 'mdl-eval-region "inferior-mdl-mode" nil t)
(autoload 'mdl-eval-defun "inferior-mdl-mode" nil t)
(autoload 'mdl-eval-last-form "inferior-mdl-mode" nil t)
(autoload 'mdl-eval-buffer "inferior-mdl-mode" nil t)
(autoload 'mdl-load-file "inferior-mdl-mode" nil t)
(autoload 'mdl-interrupt "inferior-mdl-mode" nil t)
(autoload 'mdl-reset-repl "inferior-mdl-mode" nil t)
(autoload 'mdl-stop-repl "inferior-mdl-mode" nil t)
(autoload 'mdl-run-file "inferior-mdl-mode" nil t)

(provide 'mdl-mode)
;;; mdl-mode.el ends here
