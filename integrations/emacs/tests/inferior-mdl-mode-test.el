;;; inferior-mdl-mode-test.el --- Real-process ERT tests for the MDL REPL  -*- lexical-binding: t; -*-

;; SPDX-License-Identifier: MIT-0

;;; Commentary:

;; These tests start real `mdl-repl' processes backed by MDL-Racket.
;;
;; Environment:
;;   MDL_REPL_PROGRAM      mdl-repl executable (default: the bundled
;;                         packages/mdl-repl/dist/mdl-repl.js of this checkout)
;;   MDL_RACKET_DIR        optional MDL-Racket checkout (passed via -S)
;;   MDL_REQUIRE_LISTENER  "1" to fail instead of skip when unavailable

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'inferior-mdl-mode)

(defconst mdl-test--here
  (file-name-directory (or load-file-name buffer-file-name)))

(defconst mdl-test--repl-program
  (or (getenv "MDL_REPL_PROGRAM")
      (expand-file-name "../../../packages/mdl-repl/dist/mdl-repl.js" mdl-test--here)))

(defconst mdl-test--example-dir
  (expand-file-name "../../../examples/06-interactive-listener/" mdl-test--here))

(defvar mdl-test--available 'unknown)

(defun mdl-test--available-p ()
  "Non-nil when `mdl-repl --check' succeeds."
  (when (eq mdl-test--available 'unknown)
    (setq mdl-test--available
          (and (file-executable-p mdl-test--repl-program)
               (eq 0 (apply #'call-process mdl-test--repl-program nil nil nil "--check"
                            (let ((dir (getenv "MDL_RACKET_DIR")))
                              (and dir (list "--mdl-racket-path" dir))))))))
  mdl-test--available)

(defun mdl-test--require-listener ()
  (unless (mdl-test--available-p)
    (if (equal (getenv "MDL_REQUIRE_LISTENER") "1")
        (error "MDL_REQUIRE_LISTENER=1 but %s --check failed" mdl-test--repl-program)
      (ert-skip "mdl-repl / MDL-Racket listener not available"))))

(defun mdl-test--listener-pids (root)
  "PIDs of MDL listener processes whose command line names ROOT."
  (let ((root (directory-file-name root)) pids)
    (dolist (pid (list-system-processes))
      (let ((args (cdr (assq 'args (process-attributes pid)))))
        (when (and args
                   (string-match-p "mdl/listener-protocol" args)
                   (string-match-p (regexp-quote root) args))
          (push pid pids))))
    pids))

(defun mdl-test--wait-until (pred timeout what)
  (let ((deadline (+ (float-time) timeout)))
    (while (and (not (funcall pred)) (< (float-time) deadline))
      (accept-process-output nil 0.05))
    (or (funcall pred) (error "Timed out waiting for %s" what))))

(defvar-local mdl-test--cursor nil)

(defun mdl-test--expect (buffer regexp &optional timeout)
  "Wait until REGEXP appears in BUFFER after the last match; return match 0."
  (with-current-buffer buffer
    (unless mdl-test--cursor (setq mdl-test--cursor (point-min-marker)))
    (let ((found nil)
          (deadline (+ (float-time) (or timeout 30))))
      (while (and (not found) (< (float-time) deadline))
        (save-excursion
          (goto-char mdl-test--cursor)
          (when (re-search-forward regexp nil t)
            (setq found (match-string-no-properties 0))
            (set-marker mdl-test--cursor (point))))
        (unless found (accept-process-output nil 0.05)))
      (or found
          (error "Did not see %S in %s:\n%s" regexp (buffer-name)
                 (buffer-substring-no-properties mdl-test--cursor (point-max)))))))

(defun mdl-test--wait-idle (buffer)
  (mdl-test--wait-until (lambda () (eq (buffer-local-value 'mdl-repl--state buffer) 'idle))
                        30 "idle REPL"))

(defmacro mdl-test--with-project (spec &rest body)
  "Run BODY with temporary MDL project directories.
SPEC is (VAR...) — each VAR is bound to a fresh directory name.  All REPLs
started in them are stopped afterwards and checked for orphaned listeners."
  (declare (indent 1))
  `(progn
     (mdl-test--require-listener)
     (let* ((mdl-repl-program mdl-test--repl-program)
            (mdl-racket-collection-path (getenv "MDL_RACKET_DIR"))
            (mdl-repl-pop-to-buffer nil)
            ,@(mapcar (lambda (v)
                        `(,v (file-name-as-directory
                              (file-truename (make-temp-file "mdl-emacs-test-" t)))))
                      spec))
       (unwind-protect
           (progn ,@body)
         (dolist (root (list ,@spec))
           (let ((buf (mdl-repl--buffer-for-root root)))
             (when (buffer-live-p buf)
               (let ((proc (get-buffer-process buf)))
                 (when (process-live-p proc) (delete-process proc)))
               (kill-buffer buf)))
           (dolist (b (buffer-list))
             (when (and (buffer-file-name b)
                        (string-prefix-p root (buffer-file-name b)))
               (with-current-buffer b (set-buffer-modified-p nil))
               (kill-buffer b)))
           (mdl-test--wait-until (lambda () (null (mdl-test--listener-pids root)))
                                 15 "listener cleanup")
           (delete-directory root t))))))

(defun mdl-test--visit (root name content)
  "Create ROOT/NAME with CONTENT, visit it in `mdl-mode', return the buffer."
  (let ((file (expand-file-name name root)))
    (make-directory (file-name-directory file) t)
    (with-temp-file file (insert content))
    (let ((buf (find-file-noselect file)))
      (with-current-buffer buf
        (setq-local mdl-repl-project-root root)
        (should (eq major-mode 'mdl-mode)))
      buf)))

(defun mdl-test--repl (root)
  (or (mdl-repl--buffer-for-root root) (error "No REPL for %s" root)))

;;;; Tests

(ert-deftest mdl-repl-starts-a-real-listener ()
  (mdl-test--with-project (root)
    (let ((buf (let ((default-directory root)) (mdl-repl root))))
      (should (eq (buffer-local-value 'major-mode buf) 'inferior-mdl-mode))
      (should (string-match-p "\\*mdl: mdl-emacs-test-" (buffer-name buf)))
      (mdl-test--expect buf "MDL Interactive Listener")
      (mdl-test--expect buf (concat "session root: " (regexp-quote (directory-file-name root))))
      (should (= 1 (length (mdl-test--listener-pids root))))
      ;; Typing at the prompt works like a terminal.
      (with-current-buffer buf
        (goto-char (point-max))
        (insert "<+ 20 22>")
        (comint-send-input))
      (mdl-test--expect buf "^42$"))))

(ert-deftest mdl-repl-evaluates-forms-from-source-buffers-with-persistent-state ()
  (mdl-test--with-project (root)
    (let* ((src (mdl-test--visit root "scratch.mud"
                                 (concat "<SETG COUNTER 1>\n\n"
                                         "<DEFINE SQUARE (N)\n  ;\"square it\"\n  <* .N .N>>\n\n"
                                         "<SETG COUNTER <+ ,COUNTER 1>>\n"
                                         "<SQUARE <SQUARE 3>>\n")))
           repl)
      (with-current-buffer src
        ;; C-M-x on a multiline DEFINE (point inside its body).
        (goto-char (point-min))
        (search-forward "<* .N")
        (mdl-eval-defun)
        (setq repl (mdl-test--repl root))
        (mdl-test--expect repl "#<FUNCTION>")
        (mdl-test--wait-idle repl)
        ;; C-x C-e after a nested form evaluates just that form.
        (goto-char (point-min))
        (search-forward "<SQUARE 3>")
        (mdl-eval-last-form)
        (mdl-test--expect repl "^9$")
        (mdl-test--wait-idle repl)
        ;; Region.
        (goto-char (point-min))
        (mdl-eval-region (point-min) (line-end-position))
        (mdl-test--expect repl "^1$")
        (mdl-test--wait-idle repl)
        (goto-char (point-min))
        (search-forward "<SETG COUNTER <+")
        (mdl-eval-defun)
        (mdl-test--expect repl "^2$")
        (mdl-test--wait-idle repl))
      ;; Persistent across separate commands; typed input sees editor state.
      (with-current-buffer repl
        (goto-char (point-max))
        (insert ",COUNTER")
        (comint-send-input))
      (mdl-test--expect repl "^2$"))))

(ert-deftest mdl-repl-eval-buffer-and-multiline-transfer ()
  (mdl-test--with-project (root)
    (let ((src (mdl-test--visit root "all.mud"
                                (concat "<SETG GREETING \"multi\nline <not a form>\">\n"
                                        "<LENGTH ,GREETING>\n"))))
      (with-current-buffer src (mdl-eval-buffer))
      (let ((repl (mdl-test--repl root)))
        ;; "multi" + newline + "line <not a form>" = 23 characters, verbatim.
        (mdl-test--expect repl "^23$")))))

(ert-deftest mdl-repl-errors-show-source-locations-and-keep-the-session ()
  (mdl-test--with-project (root)
    (let ((src (mdl-test--visit root "err.mud" "<SETG KEEP 7>\n\n\n   <FOO 1>\n<COND>\n")))
      (with-current-buffer src
        (mdl-eval-region (point-min) (line-end-position))
        (mdl-test--wait-idle (mdl-test--repl root))
        (goto-char (point-min))
        (search-forward "<FOO")
        (mdl-eval-defun))
      (let ((repl (mdl-test--repl root)))
        (mdl-test--expect repl "RUNTIME_ERROR")
        (mdl-test--expect repl (concat "at " (regexp-quote (expand-file-name "err.mud" root)) ":4:4"))
        (mdl-test--wait-idle repl)
        (with-current-buffer src
          (goto-char (point-max))
          (mdl-eval-last-form))
        (mdl-test--expect repl "COMPILER_ERROR")
        (mdl-test--wait-idle repl)
        (should (process-live-p (get-buffer-process repl)))
        (with-current-buffer repl
          (goto-char (point-max))
          (insert ",KEEP")
          (comint-send-input))
        (mdl-test--expect repl "^7$")))))

(ert-deftest mdl-repl-loads-historical-files-relative-to-the-project ()
  (mdl-test--with-project (root)
    (copy-file (expand-file-name "defs.mud" mdl-test--example-dir)
               (expand-file-name "lib/defs.mud" (progn (make-directory (expand-file-name "lib" root)) root)))
    (let ((defs (find-file-noselect (expand-file-name "lib/defs.mud" root))))
      (with-current-buffer defs
        (setq-local mdl-repl-project-root root)
        (mdl-load-file buffer-file-name))
      (let ((repl (mdl-test--repl root)))
        (mdl-test--expect repl "; loaded lib/defs\\.mud")
        (mdl-test--wait-idle repl)
        (with-current-buffer repl
          (dolist (input '("<SQUARE 7>" "<SUM-TO 10>" ",GREETING"))
            (goto-char (point-max))
            (insert input)
            (comint-send-input)
            (mdl-test--wait-idle repl)))
        (mdl-test--expect repl "^49$")
        (mdl-test--expect repl "^55$")
        (mdl-test--expect repl "^\"Hello from persistent MDL listener!\"$")))))

(ert-deftest mdl-repl-refuses-lang-modules-and-runs-them-standalone ()
  (mdl-test--with-project (root)
    (let ((mod (mdl-test--visit root "mod.mdl" "#lang mdl\n<PRINC \"from module\">\n")))
      (with-current-buffer mod
        (should-error (mdl-eval-buffer) :type 'user-error)
        (should-error (mdl-load-file buffer-file-name) :type 'user-error)
        (let ((run (mdl-run-file buffer-file-name)))
          (unwind-protect
              (progn
                (mdl-test--wait-until (lambda () (not (process-live-p (get-buffer-process run))))
                                      60 "module run")
                (should (string-match-p "from module"
                                        (with-current-buffer run (buffer-string)))))
            (kill-buffer run)))))))

(ert-deftest mdl-repl-interrupts-and-stays-usable ()
  (mdl-test--with-project (root)
    (let ((src (mdl-test--visit root "loop.mud" "<SETG N 5>\n<REPEAT () <+ 1 1>>\n<+ 20 22>\n")))
      (with-current-buffer src
        (mdl-eval-region (point-min) (line-end-position))
        (let ((repl (mdl-test--repl root)))
          (mdl-test--wait-idle repl)
          (goto-char (point-min))
          (search-forward "<REPEAT")
          (mdl-eval-defun)
          (sleep-for 0.5)
          ;; Editor commands are refused while the evaluation runs.
          (should-error (mdl-eval-region (point-min) (line-end-position)) :type 'user-error)
          (mdl-interrupt)
          (mdl-test--expect repl "; interrupted")
          (mdl-test--wait-idle repl)
          (goto-char (point-max))
          (mdl-eval-last-form)
          (mdl-test--expect repl "^42$")
          (mdl-test--wait-idle repl)
          (with-current-buffer repl
            (goto-char (point-max))
            (insert ",N")
            (comint-send-input))
          (mdl-test--expect repl "^5$"))))))

(ert-deftest mdl-repl-forwards-program-input ()
  (mdl-test--with-project (root)
    (let ((repl (mdl-repl root)))
      (mdl-test--wait-idle repl)
      (with-current-buffer repl
        (goto-char (point-max))
        (insert "<SETG BUF <ISTRING 5>>")
        (comint-send-input)
        (mdl-test--wait-idle repl)
        (goto-char (point-max))
        (insert "<PROG () <READSTRING ,BUF ,INCHAN> ,BUF>")
        (comint-send-input)
        (sleep-for 0.3)
        (should (eq mdl-repl--state 'busy))
        (goto-char (point-max))
        (insert "hello")
        (comint-send-input))
      (mdl-test--expect repl "^\"hello\"$"))))

(ert-deftest mdl-repl-reset-clears-state-and-stop-leaves-no-orphans ()
  (mdl-test--with-project (root)
    (let ((src (mdl-test--visit root "s.mud" "<SETG COUNTER 5>\n,COUNTER\n")))
      (with-current-buffer src
        (mdl-eval-region (point-min) (line-end-position))
        (let ((repl (mdl-test--repl root)))
          (mdl-test--expect repl "^5$")
          (mdl-test--wait-idle repl)
          (let ((old-pids (mdl-test--listener-pids root)))
            (mdl-reset-repl)
            (mdl-test--expect repl "new listener session started")
            (should (= 1 (length (mdl-test--listener-pids root))))
            (should-not (equal old-pids (mdl-test--listener-pids root))))
          (goto-char (point-max))
          (mdl-eval-last-form)
          (mdl-test--expect repl "unassigned MDL global COUNTER")
          (mdl-test--wait-idle repl)
          (mdl-stop-repl)
          (should-not (process-live-p (get-buffer-process repl)))
          (should (buffer-live-p repl))
          (mdl-test--wait-until (lambda () (null (mdl-test--listener-pids root)))
                                10 "listener exit after stop"))))))

(ert-deftest mdl-repl-separate-projects-do-not-share-state ()
  (mdl-test--with-project (root-a root-b)
    (let ((a (mdl-test--visit root-a "a.mud" "<SETG SHARED 1>\n"))
          (b (mdl-test--visit root-b "b.mud" ",SHARED\n")))
      (with-current-buffer a (mdl-eval-buffer))
      (let ((repl-a (mdl-test--repl root-a)))
        (mdl-test--expect repl-a "^1$")
        (with-current-buffer b (mdl-eval-buffer))
        (let ((repl-b (mdl-test--repl root-b)))
          (should-not (eq repl-a repl-b))
          (should-not (equal (buffer-name repl-a) (buffer-name repl-b)))
          (mdl-test--expect repl-b "unassigned MDL global SHARED")
          (should (= 1 (length (mdl-test--listener-pids root-a))))
          (should (= 1 (length (mdl-test--listener-pids root-b)))))))))

(ert-deftest mdl-repl-uses-project-root-from-project-el ()
  (mdl-test--require-listener)
  (unless (executable-find "git") (ert-skip "git not available"))
  (mdl-test--with-project (root)
    (let ((default-directory root))
      (call-process "git" nil nil nil "init" "-q"))
    (let* ((file (expand-file-name "sub/dir/x.mud" root))
           (buf (progn (make-directory (file-name-directory file) t)
                       (with-temp-file file (insert "<+ 1 1>\n"))
                       (find-file-noselect file))))
      (with-current-buffer buf
        (should (equal (mdl-repl-root) root))))))

(provide 'inferior-mdl-mode-test)
;;; inferior-mdl-mode-test.el ends here
