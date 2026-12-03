#lang racket/base
(require racket/file
         racket/string
         json)

(define args (current-command-line-arguments))
(when (< (vector-length args) 2)
  (eprintf "Usage: racket dump-ast.rkt <mdl-racket-dir> <listfile>\n")
  (exit 2))

(define mdl-racket-dir (vector-ref args 0))
(define list-file (vector-ref args 1))
(define parser-path (build-path mdl-racket-dir "mdl" "parser.rkt"))

(define parse-mdl (dynamic-require parser-path 'parse-mdl))
(define exn:fail:mdl-reader? (dynamic-require parser-path 'exn:fail:mdl-reader?))
(define exn:fail:mdl-reader-line (dynamic-require parser-path 'exn:fail:mdl-reader-line))
(define exn:fail:mdl-reader-column (dynamic-require parser-path 'exn:fail:mdl-reader-column))
(define mdl-node? (dynamic-require parser-path 'mdl-node?))
(define mdl-node-kind (dynamic-require parser-path 'mdl-node-kind))
(define mdl-node-value (dynamic-require parser-path 'mdl-node-value))
(define mdl-node-line (dynamic-require parser-path 'mdl-node-line))
(define mdl-node-column (dynamic-require parser-path 'mdl-node-column))

(define (value->jsexpr v)
  (cond
    [(mdl-node? v)
     (hasheq 'kind (symbol->string (mdl-node-kind v))
             'value (value->jsexpr (mdl-node-value v))
             'line (mdl-node-line v)
             'column (mdl-node-column v))]
    [(string? v) v]
    [(char? v) (hasheq 'char (string v))]
    [(list? v) (map value->jsexpr v)]
    [(pair? v) (hasheq 'type (value->jsexpr (car v))
                       'payload (value->jsexpr (cdr v)))]
    [(symbol? v) (symbol->string v)]
    [(boolean? v) v]
    [(number? v) v]
    [else (format "~s" v)]))

(define (strip-lang-line text)
  (if (regexp-match? #px"^#lang\\s+mdl(?:$|\\s)" text)
      (regexp-replace #px"^[^\r\n]*" text "")
      text))

(define files (file->lines list-file))
(for ([file (in-list files)])
  (unless (string=? (string-trim file) "")
    (define content (strip-lang-line (file->string file)))
    (with-handlers ([exn:fail:mdl-reader?
                     (lambda (e)
                       (write-json
                        (hasheq 'file file
                                'ok #f
                                'error (exn-message e)
                                'line (exn:fail:mdl-reader-line e)
                                'column (exn:fail:mdl-reader-column e)))
                       (newline))]
                    [exn:fail?
                     (lambda (e)
                       (write-json
                        (hasheq 'file file
                                'ok #f
                                'error (exn-message e)
                                'line 1
                                'column 1))
                       (newline))])
      (define nodes (parse-mdl content #:source file))
      (write-json
       (hasheq 'file file
               'ok #t
               'nodes (map value->jsexpr nodes)))
      (newline))))
