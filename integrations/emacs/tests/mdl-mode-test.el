;;; mdl-mode-test.el --- ERT tests for mdl-mode  -*- lexical-binding: t; -*-

;; SPDX-License-Identifier: MIT-0

;;; Commentary:

;; Offline tests: no processes are started.

;;; Code:

(require 'ert)
(require 'mdl-mode)

(defmacro mdl-test--with-buffer (text &rest body)
  "Run BODY in a fontified `mdl-mode' buffer containing TEXT."
  (declare (indent 1))
  `(with-temp-buffer
     (insert ,text)
     (mdl-mode)
     (font-lock-ensure)
     (syntax-propertize (point-max))
     (goto-char (point-min))
     ,@body))

(defun mdl-test--face-at (text needle &optional offset)
  "Return the face at NEEDLE (+ OFFSET) in a fontified buffer of TEXT."
  (mdl-test--with-buffer text
    (search-forward needle)
    (let ((face (get-text-property (+ (match-beginning 0) (or offset 0)) 'face)))
      (if (listp face) (car face) face))))

(defun mdl-test--in-comment-p (text needle)
  "Non-nil if NEEDLE inside TEXT is inside an MDL comment."
  (mdl-test--with-buffer text
    (search-forward needle)
    (nth 4 (syntax-ppss (match-beginning 0)))))

(ert-deftest mdl-mode-auto-mode-for-extensions-and-lang-line ()
  (dolist (name '("x.mud" "x.mdl" "dir/x.MUD"))
    (should (eq (assoc-default name auto-mode-alist #'string-match) 'mdl-mode)))
  (with-temp-buffer
    (insert "#lang mdl\n<PRINC \"hi\">\n")
    (let ((buffer-file-name "/tmp/no-extension"))
      (set-auto-mode))
    (should (eq major-mode 'mdl-mode))
    (should (mdl-lang-module-p)))
  (with-temp-buffer
    (insert "<SETG X 1>\n")
    (mdl-mode)
    (should-not (mdl-lang-module-p))))

(ert-deftest mdl-mode-semicolon-comments-the-next-object ()
  (should (mdl-test--in-comment-p ";\"a comment\" <+ 1 2>" "comment"))
  (should-not (mdl-test--in-comment-p ";\"a comment\" <+ 1 2>" "<+ 1 2>"))
  (should (mdl-test--in-comment-p ";<IGNORED <NESTED 1>> <KEEP>" "NESTED"))
  (should-not (mdl-test--in-comment-p ";<IGNORED <NESTED 1>> <KEEP>" "KEEP"))
  ;; `;' inside strings, and escaped `;', are not comments.
  (should-not (mdl-test--in-comment-p "<PRINC \"a;b\"> <FOO>" "FOO"))
  (should-not (mdl-test--in-comment-p "<FOO !\\; BAR>" "BAR"))
  ;; The comment ends with its object, even if it is a multi-line string.
  (should-not (mdl-test--in-comment-p ";\"line 1\nline 2\"\n<AFTER>" "AFTER")))

;; Same object rules as the shared parser (@mdl-tools/syntax).
(ert-deftest mdl-mode-comment-objects-follow-the-shared-parser ()
  ;; `;' before a commented object comments both.
  (should (mdl-test--in-comment-p "; ;\"x\" <FOO> <BAR>" "FOO"))
  (should-not (mdl-test--in-comment-p "; ;\"x\" <FOO> <BAR>" "BAR"))
  ;; #TYPE and prefixes belong to the object they precede.
  (should (mdl-test--in-comment-p ";#FALSE (1) <BAR>" "1"))
  (should-not (mdl-test--in-comment-p ";#FALSE (1) <BAR>" "BAR"))
  (should (mdl-test--in-comment-p ";'#TYPE X <BAR>" "X <"))
  (should-not (mdl-test--in-comment-p ";'#TYPE X <BAR>" "BAR"))
  (should-not (mdl-test--in-comment-p ";!\\X <BAR>" "BAR"))
  ;; Pathological prefix chains do not signal.
  (should-not (mdl-test--in-comment-p
               (concat ";" (make-string 5000 ?') "X <BAR>") "BAR")))

(ert-deftest mdl-mode-editing-inside-a-multiline-comment-keeps-it-a-comment ()
  (mdl-test--with-buffer ";<COMMENTED\n  <INNER 1>\n  <INNER 2>>\n<KEEP>"
    (font-lock-ensure)
    (search-forward "<INNER 2>")
    (insert " <ADDED>")
    (goto-char (point-min))
    (search-forward "ADDED")
    (should (nth 4 (syntax-ppss (match-beginning 0))))
    (search-forward "<KEEP>")
    (should-not (nth 4 (syntax-ppss (match-beginning 0))))
    ;; Closing the comment's object early ends the comment there.
    (goto-char (point-min))
    (search-forward "<COMMENTED")
    (insert ">")
    (goto-char (point-min))
    (search-forward "INNER 1")
    (should-not (nth 4 (syntax-ppss (match-beginning 0))))))

(ert-deftest mdl-mode-character-literals-and-strings-do-not-break-structure ()
  (mdl-test--with-buffer "<FOO !\\\" !\\> \"a>b\" !\\<> <NEXT>"
    (forward-sexp 1)
    (should (looking-at " <NEXT>")))
  (mdl-test--with-buffer "<SETG X \"<<<\"> <NEXT>"
    (forward-sexp 1)
    (should (looking-at " <NEXT>")))
  (mdl-test--with-buffer "[1 (2 {3}) <4>] <NEXT>"
    (forward-sexp 1)
    (should (looking-at " <NEXT>"))))

(ert-deftest mdl-mode-sexp-motion-skips-comments ()
  (mdl-test--with-buffer "<A> ;<B <C>> <D>"
    (forward-sexp 2)
    (should (looking-back "<D>" nil))))

(ert-deftest mdl-mode-highlights-definitions-and-references ()
  (should (eq (mdl-test--face-at "<DEFINE SQUARE (N) <* .N .N>>" "SQUARE")
              'font-lock-function-name-face))
  (should (eq (mdl-test--face-at "<DEFINE SQUARE (N) <* .N .N>>" "DEFINE")
              'font-lock-keyword-face))
  (should (eq (mdl-test--face-at "<* .N .N>" ".N" 1) 'mdl-local-value-face))
  (should (eq (mdl-test--face-at "<+ ,COUNTER 1>" ",COUNTER" 1) 'mdl-global-value-face))
  (should (eq (mdl-test--face-at "<SETG COUNTER 1>" "COUNTER")
              'font-lock-variable-name-face))
  (should (eq (mdl-test--face-at "(N \"AUX\" (ACC 0))" "\"AUX\"") 'font-lock-builtin-face))
  (should (eq (mdl-test--face-at ";\"note\" <FOO>" "note") 'font-lock-comment-face))
  (should (eq (mdl-test--face-at "<PRINC \"x .Y ,Z\">" ".Y") 'font-lock-string-face))
  (should (eq (mdl-test--face-at "#lang mdl\n<FOO>" "#lang") 'mdl-prefix-face))
  ;; Decimal numbers are not local references.
  (should-not (eq (mdl-test--face-at "<+ 1.5 2>" ".5" 1) 'mdl-local-value-face)))

(defconst mdl-test--indented-source
  "<DEFINE SUM-TO (N \"AUX\" (ACC 0))
  <REPEAT ((I 1))
    <COND (<G? .I .N> <RETURN .ACC>)>
    <SET ACC <+ .ACC .I>>
    <SET I <+ .I 1>>>>

<SETG TABLE [1 2
             3 4]>

<FOO 1
     2>
"
  "Conventionally indented MDL.")

(ert-deftest mdl-mode-indentation-is-stable-on-conventional-code ()
  (mdl-test--with-buffer mdl-test--indented-source
    (indent-region (point-min) (point-max))
    (should (equal (buffer-string) mdl-test--indented-source))))

(ert-deftest mdl-mode-indentation-reindents-bodies ()
  (mdl-test--with-buffer "<DEFINE F (X)\n<+ .X 1>>\n<PROG ()\n        <FOO>>"
    (indent-region (point-min) (point-max))
    (should (equal (buffer-string) "<DEFINE F (X)\n  <+ .X 1>>\n<PROG ()\n  <FOO>>"))))

(ert-deftest mdl-mode-indentation-never-touches-string-contents ()
  (let ((src "<PRINC \"first\n      second line keeps its spaces\n  third\">\n"))
    (mdl-test--with-buffer src
      (indent-region (point-min) (point-max))
      (should (equal (buffer-string) src)))))

(ert-deftest mdl-mode-comment-region-is-semantics-safe ()
  (mdl-test--with-buffer "<FOO 1 2>"
    (comment-region (point-min) (point-max))
    (should (equal (buffer-string) ";\"<FOO 1 2>\""))
    (uncomment-region (point-min) (point-max))
    (should (equal (buffer-string) "<FOO 1 2>")))
  (mdl-test--with-buffer "<PRINC \"x\">"
    (should-error (comment-region (point-min) (point-max)) :type 'user-error)
    (should (equal (buffer-string) "<PRINC \"x\">"))))

(ert-deftest mdl-mode-eglot-setup-is-optional-and-never-signals ()
  (let ((mdl-language-server-program "/nonexistent/mdl-language-server"))
    (should-not (mdl-eglot-setup)))
  ;; Starting mdl-mode must work whether or not Eglot is installed.
  (let ((mdl-eglot-auto-start t)
        (mdl-language-server-program "/nonexistent/mdl-language-server"))
    (with-temp-buffer (mdl-mode) (should (eq major-mode 'mdl-mode)))))

(ert-deftest mdl-mode-keybindings-are-local ()
  (should (eq (lookup-key mdl-mode-map (kbd "C-c C-z")) #'mdl-repl))
  (should (eq (lookup-key mdl-mode-map (kbd "C-M-x")) #'mdl-eval-defun))
  (should (eq (lookup-key mdl-mode-map (kbd "C-x C-e")) #'mdl-eval-last-form))
  (should (eq (lookup-key mdl-mode-map (kbd "C-c C-r")) #'mdl-eval-region))
  (should (eq (lookup-key mdl-mode-map (kbd "C-c C-b")) #'mdl-eval-buffer))
  (should (eq (lookup-key mdl-mode-map (kbd "C-c C-l")) #'mdl-load-file))
  (should (eq (lookup-key mdl-mode-map (kbd "C-c C-c")) #'mdl-interrupt))
  (should (eq (lookup-key mdl-mode-map (kbd "C-c C-k")) #'mdl-reset-repl))
  (should-not (eq (lookup-key global-map (kbd "C-c C-z")) #'mdl-repl)))

(provide 'mdl-mode-test)
;;; mdl-mode-test.el ends here
