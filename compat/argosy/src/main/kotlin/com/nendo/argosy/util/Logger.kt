// A stand-in for Argosy's Android logger, which its sync filter calls: the compat suite runs on a JVM.
package com.nendo.argosy.util

object Logger {
    fun debug(tag: String, message: String) {}
}
