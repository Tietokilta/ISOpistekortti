import { useState } from "react";
import { StatusButton } from "./StatusButton.jsx";

export function Card({ task, tasks, setTasks }) {
  const [isOpen, setIsOpen] = useState(false);
  //console.log(task)

  //different buttons for different types of tasks
  return (
    <div
      className={`mb-4 w-80 rounded-2xl p-6 shadow-lg ${
        task.status === "done" ? "bg-green-400" : "bg-white"
      }`}
    >
      <button
        className="flex w-full items-center justify-between border-b p-4 text-left text-lg font-bold text-gray-900"
        onClick={() => setIsOpen(!isOpen)}
      >
        {task.title}
        <span
          className={`transform transition-transform ${isOpen ? "rotate-180" : "rotate-0"}`}
        >
          ▼
        </span>
      </button>
      {isOpen && (
        <div className="p-4 text-gray-600">
          {task.description}
          <StatusButton task={task} tasks={tasks} setTasks={setTasks} />
        </div>
      )}
    </div>
  );
}
